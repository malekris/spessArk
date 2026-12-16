import { useCallback, useEffect, useState } from "react";
import { loadPdfTools } from "../../../utils/loadPdfTools";
import { accountsRequest } from "../api";

const money = new Intl.NumberFormat("en-UG", { style: "currency", currency: "UGX", maximumFractionDigits: 0 });
const dateTime = (value) => new Date(value).toLocaleString("en-GB", {
  timeZone: "Africa/Kampala",
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const paymentDate = (value) => {
  if (!value) return "Date unavailable";
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00+03:00`);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return date.toLocaleDateString("en-GB", {
    timeZone: "Africa/Kampala",
    day: "2-digit",
    month: "long",
    year: "numeric",
  });
};

export default function AccountsReceipts({ refreshKey = 0 }) {
  const [query, setQuery] = useState("");
  const [receipts, setReceipts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [printingId, setPrintingId] = useState(null);

  const loadReceipts = useCallback(async () => {
    try {
      setLoading(true);
      const params = new URLSearchParams();
      if (query.trim()) params.set("search", query.trim());
      const body = await accountsRequest(`/receipts?${params.toString()}`);
      setReceipts(body.receipts || []);
      setError("");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    const timer = window.setTimeout(loadReceipts, 220);
    return () => window.clearTimeout(timer);
  }, [loadReceipts, refreshKey]);

  const openReceipt = async (receipt) => {
    const previewWindow = window.open("", "_blank");
    try {
      setPrintingId(receipt.receipt_number);
      const { jsPDF } = await loadPdfTools();
      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a5" });
      const width = doc.internal.pageSize.getWidth();
      doc.setProperties({ title: receipt.receipt_number, subject: "SPESS Accounts payment receipt", creator: "SPESS Accounts" });
      doc.setDrawColor(18, 97, 73);
      doc.setLineWidth(1.1);
      doc.line(12, 12, width - 12, 12);
      doc.setFont("helvetica", "bold");
      doc.setTextColor(18, 33, 27);
      doc.setFontSize(13);
      doc.text("ST. PHILLIP'S EQUATORIAL SECONDARY SCHOOL", width / 2, 22, { align: "center" });
      doc.setFontSize(10);
      doc.text("SPESS ACCOUNTS PAYMENT RECEIPT", width / 2, 29, { align: "center" });
      doc.setFontSize(9);
      doc.setTextColor(92, 103, 97);
      doc.text(receipt.receipt_number, width / 2, 35, { align: "center" });

      const lines = [
        ["Received from", receipt.learner_name],
        ["Class / Stream", `${receipt.class_level} ${receipt.stream}`],
        ["Section", receipt.residence_type === "Boarding" ? "Hostel" : "Day"],
        ["Period", `${receipt.term} ${receipt.academic_year}`],
        ["Amount received", money.format(Number(receipt.amount_received || 0))],
        ["Term total after payment", money.format(Number(receipt.new_amount || 0))],
        ["Received by", receipt.recorded_by_name || "Accounts Office"],
        ["Payment date", paymentDate(receipt.payment_date)],
        ["Posted", dateTime(receipt.created_at)],
      ];
      let y = 47;
      lines.forEach(([label, value], index) => {
        doc.setFillColor(index % 2 ? 248 : 242, index % 2 ? 250 : 247, index % 2 ? 249 : 244);
        doc.rect(12, y - 5, width - 24, 10, "F");
        doc.setFont("helvetica", "bold");
        doc.setTextColor(72, 83, 77);
        doc.text(label, 16, y + 1);
        doc.setFont("helvetica", "normal");
        doc.setTextColor(18, 33, 27);
        doc.text(String(value || "-"), width - 16, y + 1, { align: "right", maxWidth: width - 63 });
        y += 11;
      });
      doc.setDrawColor(184, 138, 24);
      doc.line(12, y + 3, width - 12, y + 3);
      doc.setFontSize(7.5);
      doc.setTextColor(100, 112, 106);
      doc.text("Generated from SPESS Accounts. Keep this receipt for your records.", width / 2, y + 10, { align: "center" });
      const blobUrl = URL.createObjectURL(doc.output("blob"));
      if (previewWindow) previewWindow.location.href = blobUrl;
      else window.open(blobUrl, "_blank", "noopener,noreferrer");
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
    } catch (pdfError) {
      previewWindow?.close();
      setError(pdfError.message || "Failed to generate receipt PDF");
    } finally {
      setPrintingId(null);
    }
  };

  return (
    <section className="accounts-tool-panel" id="accounts-receipts-panel">
      <header className="accounts-tool-header">
        <div><span>Payment documents</span><h2>Receipts</h2><p>Search and reprint a receipt from every posted installment.</p></div>
        <strong>{receipts.length}</strong>
      </header>
      <div className="accounts-tool-search"><input type="search" value={query} placeholder="Learner, bursar or receipt number" onChange={(event) => setQuery(event.target.value)} /></div>
      {error ? <div className="accounts-tool-error">{error}</div> : null}
      {loading ? <div className="accounts-empty-state">Loading receipts...</div> : receipts.length ? (
        <div className="accounts-tool-list">
          {receipts.map((receipt) => (
            <article key={receipt.receipt_number}>
              <div><small>{receipt.receipt_number}</small><strong>{receipt.learner_name}</strong><span>{receipt.class_level} {receipt.stream} · Paid {paymentDate(receipt.payment_date)} · Posted {dateTime(receipt.created_at)}</span></div>
              <div className="accounts-tool-value"><strong>{money.format(Number(receipt.amount_received || 0))}</strong><span>By {receipt.recorded_by_name}</span></div>
              <button type="button" onClick={() => openReceipt(receipt)} disabled={printingId === receipt.receipt_number}>{printingId === receipt.receipt_number ? "Preparing..." : "Open PDF"}</button>
            </article>
          ))}
        </div>
      ) : <div className="accounts-empty-state">No payment receipts match this search.</div>}
    </section>
  );
}
