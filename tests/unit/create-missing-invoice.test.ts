import test from "node:test";
import assert from "node:assert/strict";
import { createCombinedInvoice, createMissingInvoice } from "../../src/lib/invoices/service";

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
      const api: any = { select: () => api, eq: () => api, in: () => api, single: result, maybeSingle: result };
      // Awaiting the query itself (no .single()) gives the rows.
      api.then = (resolve: any) => resolve({ data: rows[table], error: null });
      return api;
    },
    rpc: async (_name: string, args: any) => {
      issued.push(args.p_data);
      return { error: null };
    },
  };
  return { client, issued };
}

test("an old payment is priced like checkout, at the real address, without emailing it", async () => {
  const { client, issued } = mockAdmin(oldOrder);
  assert.deepEqual(await createMissingInvoice(client, "o1", billing), { ok: true });
  const [data] = issued;
  // 1999 + 55 delivery, plus 18% GST.
  assert.equal(data.quote.total, 2423.72);
  assert.equal(data.quote.delivery, 55);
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

test("orders bought together share one invoice and one delivery charge", async () => {
  const orders = [
    { ...oldOrder, id: "o2", order_type: "team_addon", card_quantity: 2, total_amount: 3998, created_at: "2026-12-02T06:02:00Z" },
    { ...oldOrder, id: "o1", created_at: "2026-12-02T06:00:00Z" },
    { ...oldOrder, id: "o3", order_type: "primary_card_addon", total_amount: 500, created_at: "2026-12-02T06:01:00Z" },
  ];
  const { client, issued } = mockAdmin(orders);
  assert.deepEqual(await createCombinedInvoice(client, "p1", ["o1", "o2", "o3"], billing), { ok: true });
  const [data] = issued;
  assert.deepEqual(data.orderIds, ["o1", "o3", "o2"]);
  assert.equal(data.orderType, "pro_initial");
  assert.equal(data.quote.lines.length, 3);
  assert.equal(data.quote.subtotal, 6497);
  assert.equal(data.quote.delivery, 55);
  assert.equal(data.quote.taxable, 6552);
  assert.equal(data.quote.total, 7731.36);
  assert.equal(data.autoEmail, false);
});

test("a combined invoice needs two orders of the same company", async () => {
  const { client, issued } = mockAdmin([oldOrder, { ...oldOrder, id: "o2", profile_id: "someone-else" }]);
  assert.equal((await createCombinedInvoice(client, "p1", ["o1"], billing)).ok, false);
  assert.equal((await createCombinedInvoice(client, "p1", ["o1", "o2"], billing)).ok, false);
  assert.equal(issued.length, 0);
});
