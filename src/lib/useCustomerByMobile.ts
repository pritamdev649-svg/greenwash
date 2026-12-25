import { useEffect, useState } from 'react';
import { customerService, getFullMobile } from '@backend/services/customerService';

type Customer = Awaited<ReturnType<typeof customerService.findCustomerByMobile>>;

/**
 * Looks up a customer of any shop, but only once the text is a complete mobile number.
 */
export function useCustomerByMobile(text: string) {
  const mobile = getFullMobile(text);
  const [result, setResult] = useState<{ customer: Customer; failed: boolean } | null>(null);

  useEffect(() => {
    if (!mobile) return;
    let active = true;
    customerService.findCustomerByMobile(mobile)
      .then(customer => { if (active) setResult({ customer, failed: false }); })
      .catch(err => {
        console.error('Customer lookup error:', err);
        if (active) setResult({ customer: null, failed: true });
      });
    return () => {
      active = false;
      setResult(null);
    };
  }, [mobile]);

  return {
    mobile,
    customer: result?.customer ?? null,
    failed: !!result?.failed,
    isSearching: !!mobile && !result,
    isNew: !!mobile && !!result && !result.failed && !result.customer,
  };
}
