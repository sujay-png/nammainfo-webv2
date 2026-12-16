import test from "node:test";
import assert from "node:assert/strict";
import { createMissingInvoice } from "../../src/lib/invoices/service";

const billing = { outsideKarnataka: false, state: "", gstin: "", email: "buyer@example.com" };
const oldOrder = {
  id: "o1",
  profile_id: "p1",
  order_type: "pro_initial",
  card_quantity: 1,
  total_amount: 1999,
  status: "delivered",
  shipping_address: { fullName: "Company Owner", street: "Company Headquarters" },
  razorpay_order_id: "order_1",
  razorpay_payment_id: "pay_1",
  created_at: "2026-10-02T06:00:00Z",
};

function mockAdmin(order: any, checkout: any = null) {
  const issued: any[] = [];
  const rows: Record<string, any> = {
    orders: order,
    payment_checkouts: checkout,
    profiles: { business_name: "Acme", owner_name: "Asha", address: "1 Main Road", city: "Udupi", pincode: "576101" },
  };
  const client: any = {
    from: (table: string) => {
      const result = async () => ({ data: rows[table], error: null });
      const api: any = { select: () => api, eq: () => api, single: result, maybeSingle: result };
      return api;
    },
    rpc: async (_name: string, args: any) => {
      issued.push(args.p_data);
      return { error: null };
    },
  };
  return { client, issued };
}

test("an old payment gets a GST-inclusive invoice at the real address, without emailing it", async () => {
  const { client, issued } = mockAdmin(oldOrder);
  assert.deepEqual(await createMissingInvoice(client, "o1", billing), { ok: true });
  const [data] = issued;
  assert.equal(data.quote.total, 1999);
  assert.equal(data.quote.delivery, 0);
  assert.equal(data.autoEmail, false);
  assert.deepEqual(
    [data.buyer.contactName, data.buyer.address, data.buyer.city, data.buyer.email],
    ["Asha", "1 Main Road", "Udupi", "buyer@example.com"]
  );
});

test("a payment made after GST billing keeps the tax charged at checkout", async () => {
  const quote = { total: 660.8 };
  const { client, issued } = mockAdmin({ ...oldOrder, total_amount: 660.8 }, { quote, buyer: { name: "Acme" } });
  await createMissingInvoice(client, "o1", billing);
  assert.equal(issued[0].quote, quote);
});

test("unpaid, free and cancelled orders can't be invoiced", async () => {
  for (const change of [{ razorpay_payment_id: null }, { total_amount: 0 }, { status: "cancelled" }]) {
    const { client, issued } = mockAdmin({ ...oldOrder, ...change });
    assert.equal((await createMissingInvoice(client, "o1", billing)).ok, false);
    assert.equal(issued.length, 0);
  }
});
