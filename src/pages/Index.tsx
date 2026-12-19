import Header from '@/components/Header';
import StatsCards from '@/components/StatsCards';
import DischargeStats from '@/components/DischargeStats';
import ProductForm from '@/components/ProductForm';
import ProductTable from '@/components/ProductTable';
import ExportButtons from '@/components/ExportButtons';
import DamageReportForm from '@/components/DamageReportForm';
import DamageReportList from '@/components/DamageReportList';
import DamageStats from '@/components/DamageStats';
import DashboardCharts from '@/components/DashboardCharts';

import WithdrawalRequests from '@/components/WithdrawalRequests';
import DischargeForm from '@/components/DischargeForm';
import DischargeList from '@/components/DischargeList';
import EquipmentHistory from '@/components/EquipmentHistory';
import { useInventory } from '@/hooks/useInventory';
import { useEmployees } from '@/hooks/useEmployees';
import { useWithdrawalRequests } from '@/hooks/useWithdrawalRequests';
import { useDischarges } from '@/hooks/useDischarges';
import { useLanguage } from '@/hooks/useLanguage';
import { usePermissions } from '@/hooks/usePermissions';
import { useSuppliers } from '@/hooks/useSuppliers';
import { supabase } from '@/integrations/supabase/client';

const Index = () => {
  const { t } = useLanguage();
  const {
    canAddProduct, canCreateDischarge, canCreateDamageReport, canModifyStock, canExport,
    canCancelDischarge, canApproveWithdrawal, canEditDischarge,
    canDeleteProduct, canMergeProducts,
  } = usePermissions();
  const {
    products, movements, damageReports, isLoading, addProduct, deleteProduct, mergeProducts,
    addStockMovement, adjustStockDelta, bulkImport, addDamageReport, getTotalStock, getTotalSurface, refresh,
  } = useInventory();
  const { employees } = useEmployees();
  const { requests, createRequest, approveRequest, rejectRequest } = useWithdrawalRequests();
  const { discharges, createDischarge, markReturned, partialReturn, updateDischarge, fetchDischarges } = useDischarges();
  const { suppliers, supplierProducts, fetchSuppliers } = useSuppliers();
  
  const handleApproveRequest = async (id: string) => {
    await approveRequest(id);
    await refresh();
  };

  const handleMarkReturned = async (id: string, _productId: string, _quantity: number) => {
    const pendingItems = await markReturned(id);
    for (const item of pendingItems) {
      if (item.quantity > 0) {
        await adjustStockDelta(item.product_id, item.quantity, 'إرجاع بعد ديشارج');
      }
    }
    await refresh();
    await fetchDischarges();
  };

  const handleCancelDischarge = async (id: string) => {
    const discharge = discharges.find(d => d.id === id);
    if (!discharge || discharge.status === 'cancelled') return;
    // Restore only the quantities that were not already returned.
    const items = discharge.items && discharge.items.length > 0
      ? discharge.items
      : [{ product_id: discharge.product_id, quantity: discharge.quantity, returned_quantity: 0 }];
    for (const item of items) {
      const remaining = Math.max(0, Number(item.quantity) - Number((item as any).returned_quantity || 0));
      if (remaining > 0) {
        await adjustStockDelta(item.product_id, remaining, 'إلغاء ديشارج');
      }
    }
    const { error } = await supabase.from('discharges').update({ status: 'cancelled' } as any).eq('id', id);
    if (error) throw error;
    await refresh();
    await fetchDischarges();
  };

  const handleDischargeSubmit = async (data: {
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
    const discharge = await createDischarge(data);
    await refresh();
    return discharge;
  };

  // Stock adjustment helper for edit (delta: +N stock back to inventory, -N stock taken out)
  const handleDeleteProduct = async (id: string) => {
    await deleteProduct(id);
    await fetchSuppliers();
  };

  const handleMergeProducts = async (sourceId: string, targetId: string) => {
    await mergeProducts(sourceId, targetId);
    await fetchSuppliers();
  };

  const handleStockAdjust = async (productId: string, delta: number) => {
    if (!delta) return;
    await adjustStockDelta(productId, delta, 'Modification décharge');
  };

  const handleStockReturn = async (productId: string, quantity: number) => {
    if (quantity <= 0) return;
    await adjustStockDelta(productId, quantity, 'Retour partiel décharge');
  };

  const handlePartialReturn = async (
    dischargeId: string,
    returns: { item_id: string; product_id: string; quantity: number; new_returned_total: number }[]
  ) => {
    await partialReturn(dischargeId, returns);
    await refresh();
  };

  const handleEditDischarge = async (
    id: string,
    data: {
      employee_id?: string;
      project?: string | null;
      notes?: string | null;
      has_delivery_note?: boolean;
      delivery_destination?: string | null;
      delivery_driver?: string | null;
      delivery_vehicle_plate?: string | null;
      items?: { id?: string; product_id: string; quantity: number }[];
    },
  ) => {
    await updateDischarge(id, data, handleStockAdjust);
    await refresh();
  };

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-3">
          <div className="h-10 w-10 animate-spin rounded-full border-3 border-primary border-t-transparent" />
          <p className="text-sm text-muted-foreground">{t.loading}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <Header />
      <main className="container mx-auto px-4 sm:px-6 py-6 space-y-6 max-w-7xl">
        
        <StatsCards products={products} movements={movements} totalStock={getTotalStock()} totalSurface={getTotalSurface()} />
        <DischargeStats discharges={discharges} products={products} employees={employees} />
        <DashboardCharts products={products} movements={movements} damageReports={damageReports} />
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            {canAddProduct && <ProductForm onSubmit={addProduct} />}
            {canCreateDamageReport && <DamageReportForm products={products} employees={employees} onSubmit={addDamageReport} />}
            {canCreateDischarge && <DischargeForm products={products} employees={employees} onSubmit={handleDischargeSubmit} onStockOut={addStockMovement} onAddProduct={addProduct} />}
          </div>
          {canExport && <ExportButtons products={products} movements={movements} onImport={bulkImport} />}
        </div>
        <DischargeList
          discharges={discharges}
          products={products}
          employees={employees}
          onMarkReturned={handleMarkReturned}
          onCancel={canCancelDischarge ? handleCancelDischarge : undefined}
          onEditDischarge={canEditDischarge ? handleEditDischarge : undefined}
          onPartialReturn={canEditDischarge ? handlePartialReturn : undefined}
          onStockAdjust={canModifyStock ? handleStockAdjust : undefined}
          onStockReturn={canModifyStock ? handleStockReturn : undefined}
        />
        <EquipmentHistory discharges={discharges} products={products} employees={employees} />
        <ProductTable products={products} movements={movements} onDelete={canDeleteProduct ? handleDeleteProduct : undefined} onMerge={canMergeProducts ? handleMergeProducts : undefined} onStockMovement={canModifyStock ? addStockMovement : undefined} onRefresh={refresh} employees={employees} suppliers={suppliers} supplierProducts={supplierProducts} />
        <WithdrawalRequests requests={requests} products={products} employees={employees} onCreateRequest={createRequest} onApprove={canApproveWithdrawal ? handleApproveRequest : undefined} onReject={canApproveWithdrawal ? rejectRequest : undefined} />
        <DamageStats reports={damageReports} />
        <DamageReportList reports={damageReports} products={products} />
      </main>
      <footer className="border-t border-border/50 py-5 mt-8">
        <div className="container mx-auto px-4 text-center text-xs text-muted-foreground/60">
          {t.footer} © {new Date().getFullYear()}
        </div>
      </footer>
    </div>
  );
};

export default Index;
