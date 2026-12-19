interface TranslationLookup {
  insufficientStock: string;
  productInUse: string;
  operationFailed: string;
}

const extractMessage = (error: unknown): string => {
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message?: unknown }).message || '');
  }
  return '';
};

/**
 * Converts Supabase/RPC errors into a user-facing message. RPC errors are
 * raised as `CODE:detail` so the detail can be shown next to a translation.
 */
export const getLocalizedError = (error: unknown, t: TranslationLookup): string => {
  const message = extractMessage(error);

  if (message.includes('PRODUCT_IN_USE')) return t.productInUse;

  if (message.includes('INSUFFICIENT_STOCK:')) {
    const designation = message.split('INSUFFICIENT_STOCK:').pop()?.trim();
    return designation ? `${t.insufficientStock}: ${designation}` : t.insufficientStock;
  }

  return message || t.operationFailed;
};
