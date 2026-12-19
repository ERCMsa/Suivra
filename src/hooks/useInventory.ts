import { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Tables } from '@/integrations/supabase/types';

export type Product = Tables<'products'>;
export type StockMovement = Tables<'stock_movements'>;

export interface DamageReport {
  id: string;
  product_id: string;
  damage_date: string;
  description: string;
  severity: string;
  responsible_person: string | null;
  responsible_team: string | null;
  quantity_damaged: number;
  action_taken: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
}

export interface ProductFormData {
  designation: string;
  type: string;
  color: string;
  thickness: number;
  unit: string;
  quantity: number;
  length: number;
  width: number;
  image_url?: string;
}

export const useInventory = () => {
  const [products, setProducts] = useState<Product[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [damageReports, setDamageReports] = useState<DamageReport[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const fetchProducts = useCallback(async () => {
    const { data } = await supabase.from('products').select('*').order('created_at', { ascending: false });
    if (data) setProducts(data);
  }, []);

  const fetchMovements = useCallback(async () => {
    const { data } = await supabase.from('stock_movements').select('*').order('created_at', { ascending: false });
    if (data) setMovements(data);
  }, []);

  const fetchDamageReports = useCallback(async () => {
    const { data } = await supabase.from('damage_reports').select('*').order('created_at', { ascending: false });
    if (data) setDamageReports(data as DamageReport[]);
  }, []);

  useEffect(() => {
    const load = async () => {
      await Promise.all([fetchProducts(), fetchMovements(), fetchDamageReports()]);
      setIsLoading(false);
    };
    load();
  }, [fetchProducts, fetchMovements, fetchDamageReports]);

  const calculateSurface = (quantity: number, length: number, width: number) =>
    parseFloat((quantity * length * width).toFixed(2));

  const addProduct = async (data: ProductFormData & { location?: string }) => {
    const surface = calculateSurface(data.quantity, data.length, data.width);
    const user = (await supabase.auth.getUser()).data.user;

    const { data: newProduct, error } = await supabase
      .from('products')
      .insert({ ...data, surface, created_by: user?.id, location: (data as any).location || 'Magasin' } as any)
      .select()
      .single();

    if (error || !newProduct) return null;

    await supabase.from('stock_movements').insert({
      product_id: newProduct.id,
      type: 'in',
      quantity: data.quantity,
      length: data.length,
      width: data.width,
      surface,
      notes: 'إضافة مخزون أولي',
      created_by: user?.id,
    });

    await Promise.all([fetchProducts(), fetchMovements()]);
    return newProduct;
  };

  const deleteProduct = async (id: string) => {
    const { error } = await supabase.rpc('delete_product', { _product_id: id });
    if (error) throw error;
    await Promise.all([fetchProducts(), fetchMovements(), fetchDamageReports()]);
  };

  const mergeProducts = async (sourceId: string, targetId: string) => {
    const { error } = await supabase.rpc('merge_products', {
      _source_id: sourceId,
      _target_id: targetId,
    });
    if (error) throw error;
    await Promise.all([fetchProducts(), fetchMovements(), fetchDamageReports()]);
  };

  const addStockMovement = async (
    productId: string,
    type: 'in' | 'out',
    quantity: number,
    length: number,
    width: number,
    notes?: string,
    takenBy?: string
  ) => {
    const { data, error } = await supabase.rpc('apply_stock_movement', {
      _product_id: productId,
      _type: type,
      _quantity: quantity,
      _length: length,
      _width: width,
      _notes: notes ?? null,
      _taken_by: takenBy ?? null,
    });
    if (error) throw error;
    await Promise.all([fetchProducts(), fetchMovements()]);
    return data;
  };

  /**
   * Signed stock adjustment used by discharge edits/returns/cancellations.
   * Positive delta restores stock, negative delta withdraws stock. The RPC
   * computes the balance atomically from the current database value.
   */
  const adjustStockDelta = async (productId: string, delta: number, notes?: string) => {
    if (!delta) return null;
    const { data, error } = await supabase.rpc('apply_stock_delta', {
      _product_id: productId,
      _delta: delta,
      _notes: notes ?? null,
      _taken_by: null,
    });
    if (error) throw error;
    await Promise.all([fetchProducts(), fetchMovements()]);
    return data;
  };

  const bulkImport = async (items: ProductFormData[]) => {
    const user = (await supabase.auth.getUser()).data.user;
    for (const data of items) {
      const surface = calculateSurface(data.quantity, data.length, data.width);
      const { data: newProduct } = await supabase
        .from('products')
        .insert({ ...data, surface, created_by: user?.id })
        .select()
        .single();

      if (newProduct) {
        await supabase.from('stock_movements').insert({
          product_id: newProduct.id,
          type: 'in',
          quantity: data.quantity,
          length: data.length,
          width: data.width,
          surface,
          notes: 'استيراد من ملف Excel',
          created_by: user?.id,
        });
      }
    }
    await Promise.all([fetchProducts(), fetchMovements()]);
  };

  const addDamageReport = async (data: {
    product_id: string;
    description: string;
    severity: string;
    responsible_person: string;
    responsible_team: string;
    quantity_damaged: number;
    action_taken: string;
    notes: string;
  }) => {
    const user = (await supabase.auth.getUser()).data.user;
    const { error } = await supabase.from('damage_reports').insert({
      ...data,
      created_by: user?.id,
    } as any);
    if (error) throw error;
    await fetchDamageReports();
  };

  const getTotalStock = () => products.reduce((acc, p) => acc + p.quantity, 0);
  const getTotalSurface = () => parseFloat(products.reduce((acc, p) => acc + p.surface, 0).toFixed(2));

  return {
    products,
    movements,
    damageReports,
    isLoading,
    addProduct,
    deleteProduct,
    mergeProducts,
    addStockMovement,
    adjustStockDelta,
    bulkImport,
    addDamageReport,
    getTotalStock,
    getTotalSurface,
    refresh: () => Promise.all([fetchProducts(), fetchMovements(), fetchDamageReports()]),
  };
};
