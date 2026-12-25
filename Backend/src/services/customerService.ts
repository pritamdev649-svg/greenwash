import { supabase } from '../config/supabase';

export const normalizePhone = (phone: string): string => {
  if (!phone) return '';
  const digits = phone.replace(/\D/g, ''); // keep only digits
  return digits.length >= 10 ? digits.slice(-10) : digits;
};

/**
 * The 10-digit mobile number in the text, or '' until a complete one has been typed.
 */
export const getFullMobile = (text: string): string => {
  if (!/^[+\d\s()-]+$/.test(text)) return '';
  const digits = text.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  // "+91 98765432" also has 10 digits, but isn't complete yet
  return digits.length === 10 && !text.trim().startsWith('+') ? digits : '';
};

export const customerService = {
  /**
   * Fetch customers. Pass vendorId to scope to a specific vendor.
   */
  async getAllCustomers(withDetails = true, vendorId?: string | null) {
    try {
      const selectStr = withDetails ? `
          *,
          branch:branches(name),
          orders:orders(total_amount, balance_amount, payment_status, vendor_id)
        ` : '*';

      let query = supabase.from('customers').select(selectStr).order('name');
      
      if (vendorId) {
        // Fetch unique customer IDs that have orders under this vendor
        const { data: orderCustomers } = await supabase
          .from('orders')
          .select('customer_id')
          .eq('vendor_id', vendorId);
          
        const customerIds = Array.from(new Set((orderCustomers || []).map((o: any) => o.customer_id)));
        
        if (customerIds.length > 0) {
          query = query.or(`vendor_id.eq.${vendorId},id.in.(${customerIds.join(',')})`);
        } else {
          query = query.eq('vendor_id', vendorId);
        }
      }

      const { data, error } = await query;
      if (error) throw error;
      if (!withDetails) return data || [];

      return (data || []).map((customer: any) => {
        const orders = (customer.orders || []).filter((o: any) => !vendorId || o.vendor_id === vendorId);
        return {
          ...customer,
          wallet_balance: Number(customer.wallet_balance ?? customer.coins ?? 0),
          coins: Number(customer.coins ?? 0),
          total_orders: orders.length,
          pending_amount: orders.reduce((sum: number, o: any) => sum + Number(o.balance_amount || 0), 0),
        };
      });
    } catch (err) {
      console.error('customerService.getAllCustomers error:', err);
      throw err;
    }
  },

  /**
   * Find a customer of any shop by complete mobile number. Returns null if there is none.
   */
  async findCustomerByMobile(mobile: string) {
    const cleanMobile = getFullMobile(mobile);
    if (!cleanMobile) return null;

    // Some old records have 91 or 0 in front of the number
    const { data, error } = await supabase
      .from('customers')
      .select('*, branch:branches(name)')
      .ilike('mobile', `%${cleanMobile}`);
    if (error) throw error;

    const customer = (data || []).find((c: any) => c.mobile === cleanMobile) || data?.[0];
    if (!customer) return null;
    return {
      ...customer,
      wallet_balance: Number(customer.wallet_balance ?? customer.coins ?? 0),
      coins: Number(customer.coins ?? 0),
    };
  },

  /**
   * Add a new customer. Optionally link vendor_id.
   * Checks for duplicate mobile numbers to prevent duplicate customer entries.
   */
  async addCustomer(customer: {
    name: string;
    mobile: string;
    email?: string;
    address?: string;
    branch_id?: string;
    vendor_id?: string | null;
  }) {
    const cleanMobile = normalizePhone(customer.mobile);
    if (!cleanMobile) {
      throw new Error("Mobile number is required.");
    }

    // Check if customer with same mobile already exists globally (across any vendor / website)
    const { data: existing, error: checkErr } = await supabase
      .from('customers')
      .select('id, name, mobile')
      .eq('mobile', cleanMobile);

    if (checkErr) {
      console.warn("Mobile duplicate check warning:", checkErr);
    }
    if (existing && existing.length > 0) {
      throw new Error(`Customer with mobile number "${customer.mobile}" already exists as "${existing[0].name}". Please search and select them.`);
    }

    const payload = {
      ...customer,
      name: customer.name ? customer.name.trim() : '',
      mobile: cleanMobile
    };

    const { data, error } = await supabase.from('customers').insert([payload]).select();
    if (error) throw error;
    return data[0];
  },

  async getCustomerOrders(customerId: string) {
    const { data, error } = await supabase
      .from('orders')
      .select(`
        *,
        order_items:order_items(
          quantity,
          subtotal,
          custom_item_name,
          cloth_type:cloth_types(name)
        )
      `)
      .eq('customer_id', customerId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  },

  async updateCustomer(id: string, updates: Partial<{
    name: string;
    mobile: string;
    email: string;
    address: string;
    branch_id: string;
    vendor_id: string | null;
  }>) {
    if (updates.mobile) {
      const cleanMobile = normalizePhone(updates.mobile);
      if (!cleanMobile) {
        throw new Error("Mobile number is required.");
      }

      // Check if another customer with the same mobile already exists globally
      const { data: existing } = await supabase
        .from('customers')
        .select('id, name')
        .eq('mobile', cleanMobile)
        .neq('id', id);

      if (existing && existing.length > 0) {
        throw new Error(`Another customer with mobile number "${updates.mobile}" already exists as "${existing[0].name}".`);
      }
      updates.mobile = cleanMobile;
    }

    if (updates.name) {
      updates.name = updates.name.trim();
    }

    const { data, error } = await supabase.from('customers').update(updates).eq('id', id).select();
    if (error) throw error;
    return data[0];
  },

  async deleteCustomer(id: string) {
    const { error } = await supabase.from('customers').delete().eq('id', id);
    if (error) throw error;
    return true;
  },

  async setCustomerCoins(customerId: string, coins: number) {
    const newCoins = Math.max(0, coins);
    const { data, error } = await supabase
      .from('customers')
      .update({ coins: newCoins })
      .eq('id', customerId)
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  async updateCustomerCoins(customerId: string, coinsChange: number) {
    const { data: customer, error: fetchErr } = await supabase
      .from('customers')
      .select('coins')
      .eq('id', customerId)
      .single();
    if (fetchErr) throw fetchErr;

    const newCoins = Math.max(0, (customer?.coins || 0) + coinsChange);

    const { data, error } = await supabase
      .from('customers')
      .update({ coins: newCoins })
      .eq('id', customerId)
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  async updateCustomerWallet(customerId: string, walletChange: number) {
    try {
      let currentBal = 0;
      const { data: customer, error: fetchErr } = await supabase
        .from('customers')
        .select('*')
        .eq('id', customerId)
        .maybeSingle();

      if (customer) {
        currentBal = Number(customer.wallet_balance ?? customer.coins ?? 0);
      } else if (fetchErr) {
        console.warn("Error fetching customer for wallet update:", fetchErr);
      }

      const newBal = Math.max(0, currentBal + walletChange);

      // Try updating wallet_balance column
      const { data, error } = await supabase
        .from('customers')
        .update({ wallet_balance: newBal })
        .eq('id', customerId)
        .select();

      if (!error && data && data.length > 0) {
        return { ...data[0], wallet_balance: newBal };
      }

      // Fallback: update coins column if wallet_balance fails or column does not exist
      console.warn("wallet_balance update error or 0 rows, updating coins column:", error);
      const { data: coinsData, error: coinsErr } = await supabase
        .from('customers')
        .update({ coins: newBal })
        .eq('id', customerId)
        .select();

      if (!coinsErr && coinsData && coinsData.length > 0) {
        return { ...coinsData[0], wallet_balance: newBal, coins: newBal };
      }

      throw error || coinsErr || new Error("Failed to update wallet balance in database");
    } catch (err) {
      console.error("updateCustomerWallet error:", err);
      throw err;
    }
  },

  async setCustomerWallet(customerId: string, walletBalance: number) {
    try {
      const newBal = Math.max(0, walletBalance);

      const { data, error } = await supabase
        .from('customers')
        .update({ wallet_balance: newBal })
        .eq('id', customerId)
        .select();

      if (!error && data && data.length > 0) {
        return { ...data[0], wallet_balance: newBal };
      }

      const { data: coinsData, error: coinsErr } = await supabase
        .from('customers')
        .update({ coins: newBal })
        .eq('id', customerId)
        .select();

      if (!coinsErr && coinsData && coinsData.length > 0) {
        return { ...coinsData[0], wallet_balance: newBal, coins: newBal };
      }

      throw error || coinsErr || new Error("Failed to set customer wallet balance in database");
    } catch (err) {
      console.error("setCustomerWallet error:", err);
      throw err;
    }
  }
};

