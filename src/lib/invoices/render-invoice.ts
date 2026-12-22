import path from "node:path";
import PDFDocument from "pdfkit";
import { GST_PERCENT, planDaysLabel } from "@/lib/billing/gst";
import { amountInWords } from "./amount-in-words";
import type { InvoiceRecord } from "./service";

/**
 * Draws the tax invoice PDF (A4). SERVER ONLY.
 * Every position comes from the constants below, so columns and boxes stay
 * aligned whatever was bought; long lists continue on extra pages.
 */

const ASSETS = path.join(process.cwd(), "src/lib/invoices/assets");
// Liberation Sans has no rupee sign or Kannada letters; those use Noto Sans Kannada.
const FONT_FILES = {
  regular: "LiberationSans-Regular.ttf",
  bold: "LiberationSans-Bold.ttf",
  italic: "LiberationSans-Italic.ttf",
  indicRegular: "noto-sans-kannada-kannada-400-normal.woff",
  indicBold: "noto-sans-kannada-kannada-700-normal.woff",
} as const;

type Style = "regular" | "bold" | "italic";
type Align = "left" | "right" | "center";

const LEFT = 34;
const RIGHT = 561;
const MID = 305; // splits the header into seller/buyer and invoice details
const MID2 = 433; // splits the invoice details into two
const TOP = 44;
const BOTTOM = 806;
const PAD = 4;

// Left edge of each column in the items table.
const COL = { sl: LEFT, item: 56, hsn: 284, qty: 338, rate: 392, per: 450, amount: 480, end: RIGHT };

const HEADER_BOTTOM = 218;
const ITEMS_TOP = HEADER_BOTTOM + 20;
const FOOTER_HEIGHT = 262; // includes the space for the signature
const LAST_PAGE_ITEMS_BOTTOM = BOTTOM - FOOTER_HEIGHT;
const FULL_PAGE_ITEMS_BOTTOM = BOTTOM - 24;

const money = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function formatDate(iso: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "2-digit",
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("day")}-${get("month").slice(0, 3)}-${get("year")}`;
}

/** One printed line of the items table. */
interface Row {
  height: number;
  item?: { text: string; style: Style; size: number; align?: Align };
  /** Second piece of text in the item column (bill details). */
  itemRight?: string;
  cells?: { sl?: string; hsn?: string; qty?: string; rate?: string; per?: string; amount?: string };
}

export function renderInvoicePdf(invoice: InvoiceRecord): Promise<Buffer> {
  const { seller, buyer, quote, paymentId, orderedAt, planPeriod } = invoice.data;
  const orderIds = invoice.data.orderIds ?? [invoice.data.orderId];

  const doc = new PDFDocument({
    size: "A4",
    margin: 0,
    font: path.join(ASSETS, FONT_FILES.regular),
    // A fixed date makes the same invoice always give the same file (see email.ts: Resend
    // only recognises a repeated request if its content is identical).
    info: {
      Title: `Tax Invoice ${invoice.invoice_number}`,
      Author: seller.name,
      CreationDate: new Date(invoice.issued_at),
    },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  for (const [name, file] of Object.entries(FONT_FILES)) doc.registerFont(name, path.join(ASSETS, file));
  doc.lineWidth(0.7);

  // ---- text helpers (y is always the baseline) ----

  function runs(value: string, style: Style) {
    const parts = value.match(/[ಀ-೿‌‍₹]+|[^ಀ-೿‌‍₹]+/g) ?? [];
    return parts.map((part) => ({
      part,
      font: /[ಀ-೿₹]/.test(part) ? (style === "bold" ? "indicBold" : "indicRegular") : style,
    }));
  }

  function measure(value: string, style: Style, size: number): number {
    return runs(value, style).reduce((w, r) => w + doc.font(r.font).fontSize(size).widthOfString(r.part), 0);
  }

  function draw(value: string, x: number, y: number, style: Style = "regular", size = 8.5, align: Align = "left") {
    if (!value) return;
    let cursor = x;
    if (align !== "left") cursor -= measure(value, style, size) / (align === "center" ? 2 : 1);
    for (const r of runs(value, style)) {
      doc.font(r.font).fontSize(size);
      doc.text(r.part, cursor, y, { lineBreak: false, baseline: "alphabetic" });
      cursor += doc.widthOfString(r.part);
    }
  }

  function wrap(value: string, width: number, style: Style, size: number): string[] {
    const lines: string[] = [];
    let current = "";
    for (const word of value.replace(/\s+/g, " ").trim().split(" ")) {
      const next = current ? `${current} ${word}` : word;
      if (measure(next, style, size) <= width) {
        current = next;
        continue;
      }
      if (current) lines.push(current);
      current = word;
      // A single word wider than the column is cut to fit.
      while (measure(current, style, size) > width) {
        const chars = Array.from(current);
        let cut = chars.length - 1;
        while (cut > 1 && measure(chars.slice(0, cut).join(""), style, size) > width) cut--;
        lines.push(chars.slice(0, cut).join(""));
        current = chars.slice(cut).join("");
      }
    }
    if (current) lines.push(current);
    return lines;
  }

  const hLine = (y: number, x1 = LEFT, x2 = RIGHT) => doc.moveTo(x1, y).lineTo(x2, y).stroke();
  const vLine = (x: number, y1: number, y2: number) => doc.moveTo(x, y1).lineTo(x, y2).stroke();

  // ---- rows of the items table ----

  const itemWidth = COL.hsn - COL.item - PAD * 2;
  const rows: Row[] = [];
  const spacer = (height: number) => rows.push({ height });

  spacer(4);
  quote.lines.forEach((line, i) => {
    wrap(line.description, itemWidth, "bold", 9).forEach((value, n) =>
      rows.push({
        height: 12.5,
        item: { text: value, style: "bold", size: 9 },
        cells:
          n === 0
            ? {
                sl: String(i + 1),
                hsn: line.hsn,
                qty: `${line.quantity} Nos`,
                rate: money(line.rate),
                per: "Nos",
                amount: money(line.amount),
              }
            : undefined,
      })
    );
    for (const detail of line.details ?? []) {
      for (const value of wrap(detail, itemWidth, "italic", 8)) {
        rows.push({ height: 11, item: { text: value, style: "italic", size: 8 } });
      }
    }
    spacer(4);
  });

  if (planPeriod) {
    const dates = `Plan period: ${formatDate(planPeriod.from)} to ${formatDate(planPeriod.to)}`;
    rows.push({ height: 12, item: { text: dates, style: "regular", size: 8.5 } });
    if (planPeriod.trialDays) {
      rows.push({ height: 11, item: { text: planDaysLabel(planPeriod.trialDays), style: "italic", size: 8 } });
    }
    spacer(4);
  }

  const ledger = (label: string, amount: string, percent?: number) =>
    rows.push({
      height: 13,
      item: { text: label, style: "bold", size: 9, align: "right" },
      cells: { amount, ...(percent ? { rate: String(percent), per: "%" } : {}) },
    });
  if (quote.discount > 0) ledger("Less: Discount", `(-) ${money(quote.discount)}`);
  if (quote.delivery > 0) ledger("Delivery Charges", money(quote.delivery));
  if (quote.interState) {
    ledger(`Output IGST @ ${GST_PERCENT}%`, money(quote.igst), GST_PERCENT);
  } else {
    ledger(`Output CGST @ ${GST_PERCENT / 2}%`, money(quote.cgst), GST_PERCENT / 2);
    ledger(`Output SGST @ ${GST_PERCENT / 2}%`, money(quote.sgst), GST_PERCENT / 2);
  }
  if (quote.roundOff) {
    ledger("Round Off", `${quote.roundOff < 0 ? "(-) " : ""}${money(Math.abs(quote.roundOff))}`);
  }
  spacer(6);
  rows.push({ height: 13, item: { text: "Bill Details:", style: "bold", size: 8.5 } });
  rows.push({
    height: 13,
    item: { text: `New Ref  ${invoice.invoice_number}`, style: "regular", size: 8.5 },
    itemRight: `${money(quote.total)} Dr`,
  });

  // ---- split the rows into pages; the last page also needs room for the totals ----

  const heightOf = (list: Row[]) => list.reduce((sum, r) => sum + r.height, 0);
  const pages: Row[][] = [];
  let rest = rows;
  while (heightOf(rest) > LAST_PAGE_ITEMS_BOTTOM - ITEMS_TOP) {
    let count = 0;
    let used = 0;
    while (count < rest.length - 1 && used + rest[count].height <= FULL_PAGE_ITEMS_BOTTOM - ITEMS_TOP) {
      used += rest[count].height;
      count++;
    }
    pages.push(rest.slice(0, count));
    rest = rest.slice(count);
  }
  pages.push(rest);

  // ---- page parts ----

  function drawHeader(pageNumber: number) {
    draw(pageNumber === 1 ? "TAX INVOICE" : `TAX INVOICE (Page ${pageNumber})`, (LEFT + RIGHT) / 2, 30, "bold", 12, "center");

    doc.rect(LEFT, TOP, RIGHT - LEFT, HEADER_BOTTOM - TOP).stroke();
    vLine(MID, TOP, HEADER_BOTTOM);

    // Seller
    const sellerBottom = 124;
    doc.image(path.join(ASSETS, "adi-logo.jpg"), LEFT + PAD, TOP + 12, { width: 70 });
    const sx = LEFT + 79;
    draw(seller.name, sx, TOP + 12, "bold", 8.2);
    let y = TOP + 22;
    for (const value of seller.addressLines.flatMap((l) => wrap(l, MID - sx - 2, "regular", 6.2))) {
      draw(value, sx, y, "regular", 6.2);
      y += 8;
    }
    y += 2;
    for (const value of [
      `GSTIN/UIN: ${seller.gstin}`,
      `State Name : ${seller.state}, Code : ${seller.stateCode}`,
      `Contact : ${seller.contact}`,
      `E-Mail : ${seller.email}`,
    ]) {
      draw(value, sx, y, "regular", 7.6);
      y += 9.4;
    }
    hLine(sellerBottom, LEFT, MID);

    // Buyer. The address gets whatever room the fixed lines leave.
    y = sellerBottom + 11;
    const width = MID - LEFT - PAD * 2;
    draw("Buyer (Bill to)", LEFT + PAD, y, "regular", 8);
    y += 11;
    draw(wrap(buyer.name, width, "bold", 9)[0] ?? "", LEFT + PAD, y, "bold", 9);
    const fields: [string, string][] = [
      ["State Name", `${buyer.state}, Code : ${buyer.stateCode}`],
    ];
    if (buyer.phone) fields.unshift(["Contact", buyer.phone]);
    if (buyer.gstin) {
      fields.unshift(["GSTIN/UIN", buyer.gstin], ["PAN/IT No", buyer.gstin.slice(2, 12)]);
    }
    const fieldsTop = HEADER_BOTTOM - 6 - (fields.length - 1) * 10;
    const cityLine = [buyer.city, buyer.pincode].filter(Boolean).join(" - ");
    const address = [buyer.contactName, buyer.address, cityLine].filter(Boolean).join(", ");
    const maxLines = Math.floor((fieldsTop - 10 - y) / 9.5);
    const addressLines = address ? wrap(address, width, "regular", 8) : [];
    for (const value of addressLines.slice(0, maxLines)) {
      y += 9.5;
      draw(value, LEFT + PAD, y, "regular", 8);
    }
    fields.forEach(([label, value], i) => {
      draw(label, LEFT + PAD, fieldsTop + i * 10, "regular", 8);
      draw(`: ${value}`, LEFT + PAD + 62, fieldsTop + i * 10, "regular", 8);
    });

    // Invoice details
    const rowHeight = 27;
    const cell = (x: number, row: number, label: string, value: string) => {
      draw(label, x + PAD, TOP + row * rowHeight + 10, "regular", 8);
      draw(value, x + PAD, TOP + row * rowHeight + 21, "bold", 8.5);
    };
    cell(MID, 0, "Invoice No.", invoice.invoice_number);
    cell(MID2, 0, "Dated", formatDate(invoice.issued_at));
    const paymentIds = paymentId ? paymentId.split(", ") : [];
    // One cell is too narrow for several: the first, and how many more (all are in the remarks).
    const more = (count: number) => (count > 1 ? ` +${count - 1}` : "");
    cell(MID, 1, "Buyer's Order No.", orderIds[0].slice(0, 8).toUpperCase() + more(orderIds.length));
    cell(MID2, 1, "Dated", formatDate(orderedAt));
    cell(MID, 2, "Mode/Terms of Payment", "Paid online (Razorpay)");
    cell(MID2, 2, "Payment Ref.", (paymentIds[0] ?? "") + more(paymentIds.length));
    for (const row of [1, 2, 3]) hLine(TOP + row * rowHeight, MID, RIGHT);
    vLine(MID2, TOP, TOP + 3 * rowHeight);
    draw("Terms of Delivery", MID + PAD, TOP + 3 * rowHeight + 11, "regular", 8);
    draw(
      quote.delivery > 0 || quote.freeDelivery ? "Delivery by courier to the buyer's address" : "Online service, no physical delivery",
      MID + PAD,
      TOP + 3 * rowHeight + 22,
      "bold",
      8
    );
    draw(`Place of Supply : ${buyer.state}`, MID + PAD, TOP + 3 * rowHeight + 34, "regular", 8);
  }

  const columnEdges = [COL.item, COL.hsn, COL.qty, COL.rate, COL.per, COL.amount];
  const centerOf = (a: number, b: number) => (a + b) / 2;

  function drawItems(list: Row[], bottom: number) {
    const headY = HEADER_BOTTOM + 13;
    draw("Sl No.", centerOf(COL.sl, COL.item), headY, "regular", 6.8, "center");
    draw("Particulars", centerOf(COL.item, COL.hsn), headY, "regular", 8, "center");
    draw("HSN/SAC", centerOf(COL.hsn, COL.qty), headY, "regular", 8, "center");
    draw("Quantity", centerOf(COL.qty, COL.rate), headY, "regular", 8, "center");
    draw("Rate", centerOf(COL.rate, COL.per), headY, "regular", 8, "center");
    draw("per", centerOf(COL.per, COL.amount), headY, "regular", 8, "center");
    draw("Amount", centerOf(COL.amount, COL.end), headY, "regular", 8, "center");
    hLine(ITEMS_TOP);

    let y = ITEMS_TOP;
    for (const row of list) {
      y += row.height;
      const base = y - 2;
      if (row.item) {
        const right = row.item.align === "right";
        draw(row.item.text, right ? COL.hsn - PAD : COL.item + PAD, base, row.item.style, row.item.size, row.item.align);
      }
      if (row.itemRight) draw(row.itemRight, COL.hsn - PAD, base, "regular", 8.5, "right");
      const c = row.cells;
      if (!c) continue;
      draw(c.sl ?? "", centerOf(COL.sl, COL.item), base, "regular", 8.5, "center");
      draw(c.hsn ?? "", centerOf(COL.hsn, COL.qty), base, "regular", 8.5, "center");
      draw(c.qty ?? "", COL.rate - PAD, base, "bold", 8.5, "right");
      draw(c.rate ?? "", COL.per - PAD, base, "regular", 8.5, "right");
      draw(c.per ?? "", centerOf(COL.per, COL.amount), base, "regular", 8.5, "center");
      draw(c.amount ?? "", COL.end - PAD, base, "bold", 9, "right");
    }

    for (const x of [LEFT, ...columnEdges, RIGHT]) vLine(x, HEADER_BOTTOM, bottom);
    hLine(bottom);
  }

  function drawFooter() {
    // Total
    let top = LAST_PAGE_ITEMS_BOTTOM;
    let bottom = top + 18;
    const quantity = quote.lines.reduce((sum, line) => sum + line.quantity, 0);
    draw("Total", COL.hsn - PAD, top + 12.5, "regular", 8.5, "right");
    draw(`${quantity} Nos`, COL.rate - PAD, top + 12.5, "bold", 8.5, "right");
    draw(`₹ ${money(quote.total)}`, COL.end - PAD, top + 12.5, "bold", 10, "right");
    for (const x of columnEdges) vLine(x, top, bottom);
    hLine(bottom);

    // Amount in words
    top = bottom;
    bottom = top + 28;
    draw("Amount Chargeable (in words)", LEFT + PAD, top + 11, "regular", 8);
    draw("E. & O.E", RIGHT - PAD, top + 11, "italic", 8, "right");
    draw(amountInWords(quote.total), LEFT + PAD, top + 23, "bold", 9);
    hLine(bottom);

    // Tax table
    top = bottom;
    bottom = top + 54;
    const taxes = quote.interState
      ? [{ name: "IGST", percent: GST_PERCENT, amount: quote.igst }]
      : [
          { name: "CGST", percent: GST_PERCENT / 2, amount: quote.cgst },
          { name: "SGST/UTGST", percent: GST_PERCENT / 2, amount: quote.sgst },
        ];
    const totalLeft = 486;
    const groupWidth = 104;
    const taxesLeft = totalLeft - groupWidth * taxes.length;
    const taxableLeft = taxesLeft - 90;
    const y1 = top + 10.5;
    const y2 = top + 22.5;
    const y3 = top + 36.5;
    const y4 = top + 50;
    const cells = (y: number, style: Style, showRate: boolean) => {
      draw(money(quote.taxable), taxesLeft - PAD, y, style, 8.5, "right");
      taxes.forEach((tax, i) => {
        const x = taxesLeft + i * groupWidth;
        if (showRate) draw(`${tax.percent}%`, x + 38 - PAD, y, style, 8.5, "right");
        draw(money(tax.amount), x + groupWidth - PAD, y, style, 8.5, "right");
      });
      draw(money(quote.taxTotal), RIGHT - PAD, y, style, 8.5, "right");
    };
    draw("Taxable", centerOf(taxableLeft, taxesLeft), y1, "regular", 8, "center");
    draw("Value", centerOf(taxableLeft, taxesLeft), y2, "regular", 8, "center");
    draw("Total", centerOf(totalLeft, RIGHT), y1, "regular", 8, "center");
    draw("Tax Amount", centerOf(totalLeft, RIGHT), y2, "regular", 8, "center");
    taxes.forEach((tax, i) => {
      const x = taxesLeft + i * groupWidth;
      draw(tax.name, x + groupWidth / 2, y1, "regular", 8, "center");
      draw("Rate", x + 19, y2, "regular", 8, "center");
      draw("Amount", centerOf(x + 38, x + groupWidth), y2, "regular", 8, "center");
      hLine(top + 13.5, x, x + groupWidth);
      vLine(x, top, bottom);
      vLine(x + 38, top + 13.5, bottom);
    });
    vLine(taxableLeft, top, bottom);
    vLine(totalLeft, top, bottom);
    cells(y3, "regular", true);
    draw("Total:", taxableLeft - PAD, y4, "bold", 8.5, "right");
    cells(y4, "bold", false);
    hLine(top + 26.5);
    hLine(top + 40.5);
    hLine(bottom);

    // Tax in words
    top = bottom;
    bottom = top + 20;
    draw("Tax Amount (in words) :", LEFT + PAD, top + 13, "regular", 8);
    draw(amountInWords(quote.taxTotal), LEFT + PAD + 96, top + 13, "bold", 8.5);
    hLine(bottom);

    // Remarks, bank details, signature
    top = bottom;
    const signTop = top + 62;
    draw("Remarks:", LEFT + PAD, top + 13, "italic", 8);
    const remark =
      `Payment received in full online through Razorpay${paymentId ? ` (${paymentId})` : ""}.` +
      (orderIds.length > 1 ? ` Covers orders ${orderIds.map((id) => id.slice(0, 8).toUpperCase()).join(", ")}.` : "");
    wrap(remark, MID - LEFT - PAD * 3, "regular", 8).slice(0, 4).forEach((value, i) =>
      draw(value, LEFT + PAD, top + 24 + i * 10, "regular", 8)
    );
    draw("Company's Bank Details", MID + PAD, top + 11, "regular", 8);
    (
      [
        ["A/c Holder's Name", seller.bank.accountHolder],
        ["Bank Name", seller.bank.bankName],
        ["A/c No.", seller.bank.accountNumber],
        ["Branch & IFS Code", seller.bank.branchAndIfsc],
      ] as const
    ).forEach(([label, value], i) => {
      draw(label, MID + PAD, top + 22 + i * 11, "regular", 7.6);
      draw(":", MID + 73, top + 22 + i * 11, "regular", 7.6);
      draw(value, MID + 79, top + 22 + i * 11, "bold", 7.6);
    });
    hLine(signTop, MID, RIGHT);
    vLine(MID, top, BOTTOM);
    draw(`for ${seller.name}`, RIGHT - PAD, signTop + 11, "bold", 8, "right");
    // Centred between the two lines of text.
    doc.image(path.join(ASSETS, "signature.png"), RIGHT - PAD - 104, signTop + 15, { width: 104 });
    draw("Authorised Signatory", RIGHT - PAD, BOTTOM - 6, "regular", 8, "right");

    doc.rect(LEFT, HEADER_BOTTOM, RIGHT - LEFT, BOTTOM - HEADER_BOTTOM).stroke();
    draw("This is a computer generated invoice", (LEFT + RIGHT) / 2, BOTTOM + 14, "regular", 7.5, "center");
  }

  pages.forEach((list, i) => {
    if (i > 0) {
      doc.addPage();
      doc.lineWidth(0.7);
    }
    drawHeader(i + 1);
    if (i < pages.length - 1) {
      drawItems(list, FULL_PAGE_ITEMS_BOTTOM);
      draw("continued ...", RIGHT - PAD, FULL_PAGE_ITEMS_BOTTOM + 15, "regular", 8.5, "right");
    } else {
      drawItems(list, LAST_PAGE_ITEMS_BOTTOM);
      drawFooter();
    }
  });

  doc.end();
  return done;
}
