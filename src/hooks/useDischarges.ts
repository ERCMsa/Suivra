import { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/integrations/supabase/client';

export interface DischargeItem {
  id: string;
  discharge_id: string;
  product_id: string;
  quantity: number;
  returned_quantity: number;
  return_condition?: string | null;
  return_observation?: string | null;
  returned_at?: string | null;
  created_at: string;
}

export interface Discharge {
  id: string;
  reference: string;
  return_reference?: string | null;
  employee_id: string;
  product_id: string;
  quantity: number;
  date_out: string;
  date_returned: string | null;
  status: string;
  notes: string | null;
  project: string | null;
  has_delivery_note?: boolean;
  delivery_destination?: string | null;
  delivery_driver?: string | null;
  delivery_vehicle_plate?: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  items?: DischargeItem[];
}

export const useDischarges = () => {
  const [discharges, setDischarges] = useState<Discharge[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const fetchDischarges = useCallback(async () => {
    const PAGE = 1000;

    // Fetch all discharges (paginated — PostgREST caps each request at 1000 rows)
    const allDischarges: Discharge[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from('discharges')
        .select('*')
        .order('created_at', { ascending: false })
        .range(from, from + PAGE - 1);
      if (error || !data) break;
      allDischarges.push(...(data as Discharge[]));
      if (data.length < PAGE) break;
    }

    // Fetch ALL items (paginated) so discharges never lose rows to the 1000-row cap
    const allItems: DischargeItem[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from('discharge_items')
        .select('*')
        .order('created_at', { ascending: true })
        .range(from, from + PAGE - 1);
      if (error || !data) break;
      allItems.push(...(data as DischargeItem[]));
      if (data.length < PAGE) break;
    }

    const byDischarge = new Map<string, DischargeItem[]>();
    for (const it of allItems) {
      const list = byDischarge.get(it.discharge_id);
      if (list) list.push(it);
      else byDischarge.set(it.discharge_id, [it]);
    }

    setDischarges(allDischarges.map(d => ({ ...d, items: byDischarge.get(d.id) || [] })));
  }, []);

  useEffect(() => {
    fetchDischarges().then(() => setIsLoading(false));
  }, [fetchDischarges]);

  const generateReference = async () => {
    const now = new Date();
    const year = now.getFullYear();
    // Get the actual count from the database for the current year
    const { count } = await supabase
      .from('discharges')
      .select('*', { count: 'exact', head: true })
      .gte('created_at', `${year}-01-01`)
      .lte('created_at', `${year}-12-31T23:59:59`);
    const nextNum = (count || 0) + 1;
    return `DCH-${nextNum.toString().padStart(4, '0')}-${year}`;
  };

  const createDischarge = async (data: {
    employee_id: string;
    product_id: string;
    quantity: number;
    notes?: string;
    project?: string;
    date_out?: string;
    has_delivery_note?: boolean;
    delivery_destination?: string;
    delivery_driver?: string;
    delivery_vehicle_plate?: string;
    additional_items?: { product_id: string; quantity: number }[];
  }) => {
    const user = (await supabase.auth.getUser()).data.user;
    const reference = await generateReference();
    
    const { data: newDischarge, error } = await supabase.from('discharges').insert({
      employee_id: data.employee_id,
      product_id: data.product_id,
      quantity: data.quantity,
      notes: data.notes,
      project: data.project,
      date_out: data.date_out,
      has_delivery_note: data.has_delivery_note ?? false,
      delivery_destination: data.delivery_destination,
      delivery_driver: data.delivery_driver,
      delivery_vehicle_plate: data.delivery_vehicle_plate,
      reference,
      created_by: user?.id,
    } as any).select().single();

    if (error) throw error;

    // Insert additional items
    if (data.additional_items && data.additional_items.length > 0 && newDischarge) {
      const allItems = [
        { discharge_id: (newDischarge as any).id, product_id: data.product_id, quantity: data.quantity },
        ...data.additional_items.map(item => ({
          discharge_id: (newDischarge as any).id,
          product_id: item.product_id,
          quantity: item.quantity,
        })),
      ];
      await supabase.from('discharge_items').insert(allItems as any);
    } else if (newDischarge) {
      // Single item - still store in discharge_items for consistency
      await supabase.from('discharge_items').insert({
        discharge_id: (newDischarge as any).id,
        product_id: data.product_id,
        quantity: data.quantity,
      } as any);
    }

    await fetchDischarges();
    return newDischarge as Discharge;
  };

  const markReturned = async (id: string) => {
    const nowIso = new Date().toISOString();
    const { data: itemsData, error: itemsError } = await supabase
      .from('discharge_items')
      .select('*')
      .eq('discharge_id', id);
    if (itemsError) throw itemsError;

    const items = (itemsData as any[]) || [];
    const pendingReturns: { product_id: string; quantity: number }[] = [];

    for (const it of items) {
      const total = Number(it.quantity);
      const alreadyReturned = Number(it.returned_quantity || 0);
      const remaining = Math.max(0, total - alreadyReturned);
      if (remaining > 0) {
        pendingReturns.push({ product_id: it.product_id, quantity: remaining });
        const { error: itemError } = await supabase
          .from('discharge_items')
          .update({
            returned_quantity: total,
            returned_at: nowIso,
          } as any)
          .eq('id', it.id);
        if (itemError) throw itemError;
      }
    }

    // Legacy discharges without discharge_items rows
    if (items.length === 0) {
      const { data: legacy } = await supabase
        .from('discharges')
        .select('product_id, quantity, status')
        .eq('id', id)
        .single();
      if (legacy && legacy.status !== 'returned' && legacy.status !== 'cancelled') {
        pendingReturns.push({
          product_id: (legacy as any).product_id,
          quantity: Number((legacy as any).quantity || 0),
        });
      }
    }

    const { error } = await supabase.from('discharges').update({
      status: 'returned',
      date_returned: nowIso,
    } as any).eq('id', id);
    if (error) throw error;
    await fetchDischarges();
    return pendingReturns;
  };

  const generateReturnReference = async () => {
    const now = new Date();
    const year = now.getFullYear();
    const { count } = await supabase
      .from('discharges')
      .select('return_reference', { count: 'exact', head: true })
      .not('return_reference', 'is', null)
      .gte('updated_at', `${year}-01-01`)
      .lte('updated_at', `${year}-12-31T23:59:59`);
    const nextNum = (count || 0) + 1;
    return `BR-${nextNum.toString().padStart(4, '0')}-${year}`;
  };

  const partialReturn = async (
    dischargeId: string,
    returns: { item_id: string; product_id: string; quantity: number; new_returned_total: number; condition?: string; observation?: string }[]
  ): Promise<string | null> => {
    const nowIso = new Date().toISOString();
    const { data: existingData, error: existingError } = await supabase
      .from('discharge_items')
      .select('*')
      .eq('discharge_id', dischargeId);
    if (existingError) throw existingError;
    const existingItems: any[] = ((existingData as any[]) || []).slice();
    const existingById = new Map(existingItems.map(it => [it.id, it]));
    let normalizedReturns = returns;

    // Legacy discharges without item rows: create the missing item once so
    // partial returns can be recorded and audited like any other discharge.
    if (existingItems.length === 0 && returns.length > 0) {
      const { data: legacy, error: legacyError } = await supabase
        .from('discharges')
        .select('product_id, quantity, status')
        .eq('id', dischargeId)
        .single();
      if (legacyError) throw legacyError;
      if (!legacy || (legacy as any).status === 'cancelled') {
        throw new Error('Décharge introuvable ou annulée');
      }
      const { data: createdItem, error: createError } = await supabase
        .from('discharge_items')
        .insert({
          discharge_id: dischargeId,
          product_id: (legacy as any).product_id,
          quantity: Number((legacy as any).quantity || 0),
        } as any)
        .select()
        .single();
      if (createError || !createdItem) throw createError || new Error('Ligne de décharge introuvable');
      existingItems.push(createdItem);
      existingById.set((createdItem as any).id, createdItem);
      normalizedReturns = returns.map(r =>
        r.item_id === dischargeId
          ? { ...r, item_id: (createdItem as any).id, product_id: (legacy as any).product_id }
          : r,
      );
    }

    for (const r of normalizedReturns) {
      const existing = existingById.get(r.item_id);
      if (!existing) throw new Error('Ligne de décharge introuvable');
      const total = Number(existing.quantity);
      const currentReturned = Number(existing.returned_quantity || 0);
      const requestedDelta = Number(r.new_returned_total) - currentReturned;
      if (!Number.isFinite(requestedDelta) || requestedDelta <= 0) {
        throw new Error('Quantité retournée invalide');
      }
      if (Number(r.new_returned_total) > total) {
        throw new Error('Quantité retournée supérieure à la quantité sortie');
      }
    }

    for (const r of normalizedReturns) {
      const update: any = { returned_quantity: r.new_returned_total, returned_at: nowIso };
      if (r.condition !== undefined) update.return_condition = r.condition;
      if (r.observation !== undefined) update.return_observation = r.observation;
      const { error: itemError } = await supabase.from('discharge_items').update(update).eq('id', r.item_id);
      if (itemError) throw itemError;
    }
    const { data: allItems } = await supabase.from('discharge_items').select('*').eq('discharge_id', dischargeId);
    let returnRef: string | null = null;
    if (allItems) {
      const totalQty = (allItems as any[]).reduce((s, i) => s + Number(i.quantity), 0);
      const totalReturned = (allItems as any[]).reduce((s, i) => s + Number(i.returned_quantity || 0), 0);
      let newStatus = 'active';
      let dateReturned: string | null = null;
      if (totalReturned >= totalQty) {
        newStatus = 'returned';
        dateReturned = nowIso;
      } else if (totalReturned > 0) {
        newStatus = 'partially_returned';
      }
      const { data: dch } = await supabase.from('discharges').select('return_reference').eq('id', dischargeId).single();
      returnRef = (dch as any)?.return_reference || await generateReturnReference();
      const { error: dischargeError } = await supabase
        .from('discharges')
        .update({ status: newStatus, date_returned: dateReturned, return_reference: returnRef } as any)
        .eq('id', dischargeId);
      if (dischargeError) throw dischargeError;
    }
    await fetchDischarges();
    return returnRef;
  };

  const updateDischarge = async (
    id: string,
    data: {
      employee_id?: string;
      project?: string | null;
      notes?: string | null;
      date_out?: string;
      has_delivery_note?: boolean;
      delivery_destination?: string | null;
      delivery_driver?: string | null;
      delivery_vehicle_plate?: string | null;
      items?: { id?: string; product_id: string; quantity: number }[];
    },
    onStockAdjust?: (productId: string, delta: number) => Promise<void>
  ) => {
    const { data: currentDischarge, error: currentError } = await supabase
      .from('discharges')
      .select('status, date_returned, product_id, quantity')
      .eq('id', id)
      .single();
    if (currentError) throw currentError;
    if ((currentDischarge as any)?.status === 'cancelled') {
      throw new Error('Impossible de modifier une décharge annulée');
    }

    const { data: existingData, error: existingError } = await supabase
      .from('discharge_items')
      .select('*')
      .eq('discharge_id', id);
    if (existingError) throw existingError;
    const existingItems = (existingData as any[]) || [];

    // Validate the whole edit before touching stock so a bad line cannot
    // leave the document half-updated.
    if (data.items) {
      if (data.items.length === 0) throw new Error('Au moins un article est requis');
      for (const newItem of data.items) {
        if (!newItem.product_id || !Number.isFinite(Number(newItem.quantity)) || Number(newItem.quantity) <= 0) {
          throw new Error('Ligne de décharge invalide');
        }
        if (!newItem.id) continue;
        const match = existingItems.find(e => e.id === newItem.id);
        if (!match) continue;
        const returned = Number(match.returned_quantity || 0);
        if (newItem.product_id === match.product_id) {
          if (Number(newItem.quantity) < returned) {
            throw new Error('RETURNED_QTY_EXCEEDED');
          }
        } else if (returned > 0) {
          throw new Error('RETURNED_PRODUCT_LOCKED');
        }
      }
    }

    const updates: any = {};
    if (data.employee_id !== undefined) updates.employee_id = data.employee_id;
    if (data.project !== undefined) updates.project = data.project;
    if (data.notes !== undefined) updates.notes = data.notes;
    if (data.date_out !== undefined) updates.date_out = data.date_out;
    if (data.has_delivery_note !== undefined) updates.has_delivery_note = data.has_delivery_note;
    if (data.delivery_destination !== undefined) updates.delivery_destination = data.delivery_destination;
    if (data.delivery_driver !== undefined) updates.delivery_driver = data.delivery_driver;
    if (data.delivery_vehicle_plate !== undefined) updates.delivery_vehicle_plate = data.delivery_vehicle_plate;

    if (data.items) {
      const legacyProductId = existingItems.length === 0
        ? ((currentDischarge as any)?.product_id as string | undefined)
        : undefined;
      const legacyQuantity = Number((currentDischarge as any)?.quantity || 0);

      for (let index = 0; index < data.items.length; index++) {
        const newItem = data.items[index];
        const newQty = Number(newItem.quantity);
        const match = newItem.id ? existingItems.find(e => e.id === newItem.id) : null;

        if (match) {
          const oldQty = Number(match.quantity);
          const returned = Number(match.returned_quantity || 0);

          if (newItem.product_id === match.product_id) {
            const delta = newQty - oldQty;
            if (delta !== 0) {
              // Positive delta takes more out; negative delta restores stock.
              if (onStockAdjust) await onStockAdjust(newItem.product_id, -delta);
              const { error: itemError } = await supabase
                .from('discharge_items')
                .update({ quantity: newQty } as any)
                .eq('id', match.id);
              if (itemError) throw itemError;
              match.quantity = newQty;
            }
          } else {
            // Product changed: restore the old unreturned quantity and take
            // the new product out. Validation guarantees returned = 0 here.
            if (onStockAdjust) await onStockAdjust(match.product_id, oldQty - returned);
            if (onStockAdjust) await onStockAdjust(newItem.product_id, -newQty);
            const { error: itemError } = await supabase.from('discharge_items').update({
              product_id: newItem.product_id,
              quantity: newQty,
            } as any).eq('id', match.id);
            if (itemError) throw itemError;
            match.product_id = newItem.product_id;
            match.quantity = newQty;
          }
        } else if (legacyProductId && index === 0) {
          // Legacy discharge stored only on the discharge row: itemize the
          // line and adjust only the difference against its original values.
          if (newItem.product_id === legacyProductId) {
            const delta = newQty - legacyQuantity;
            if (delta !== 0 && onStockAdjust) await onStockAdjust(newItem.product_id, -delta);
          } else {
            if (legacyQuantity > 0 && onStockAdjust) await onStockAdjust(legacyProductId, legacyQuantity);
            if (onStockAdjust) await onStockAdjust(newItem.product_id, -newQty);
          }
          const { error: itemError } = await supabase.from('discharge_items').insert({
            discharge_id: id,
            product_id: newItem.product_id,
            quantity: newQty,
          } as any);
          if (itemError) throw itemError;
        } else {
          // New item added to the document
          if (onStockAdjust) await onStockAdjust(newItem.product_id, -newQty);
          const { error: itemError } = await supabase.from('discharge_items').insert({
            discharge_id: id,
            product_id: newItem.product_id,
            quantity: newQty,
          } as any);
          if (itemError) throw itemError;
        }
      }

      // Remove items that no longer exist: only the unreturned part goes back
      // to stock because returned quantities were already restored earlier.
      const keepIds = data.items.filter(i => i.id).map(i => i.id);
      for (const ex of existingItems) {
        if (!keepIds.includes(ex.id)) {
          const remaining = Math.max(0, Number(ex.quantity) - Number(ex.returned_quantity || 0));
          if (onStockAdjust && remaining > 0) await onStockAdjust(ex.product_id, remaining);
          const { error: deleteError } = await supabase.from('discharge_items').delete().eq('id', ex.id);
          if (deleteError) throw deleteError;
        }
      }

      const { data: finalData, error: finalError } = await supabase
        .from('discharge_items')
        .select('*')
        .eq('discharge_id', id)
        .order('created_at', { ascending: true });
      if (finalError) throw finalError;
      const finalItems = (finalData as any[]) || [];
      const first = finalItems[0];
      if (first) {
        updates.product_id = first.product_id;
        updates.quantity = first.quantity;
      }

      const totalQty = finalItems.reduce((sum, i) => sum + Number(i.quantity), 0);
      const totalReturned = finalItems.reduce((sum, i) => sum + Number(i.returned_quantity || 0), 0);
      if (totalQty > 0 && totalReturned >= totalQty) {
        updates.status = 'returned';
        updates.date_returned = (currentDischarge as any)?.date_returned || new Date().toISOString();
      } else if (totalReturned > 0) {
        updates.status = 'partially_returned';
        updates.date_returned = null;
      } else {
        updates.status = 'active';
        updates.date_returned = null;
      }
    }

    if (Object.keys(updates).length > 0) {
      const { error } = await supabase.from('discharges').update(updates).eq('id', id);
      if (error) throw error;
    }

    await fetchDischarges();
  };

  return { discharges, isLoading, createDischarge, markReturned, partialReturn, updateDischarge, fetchDischarges };
};
