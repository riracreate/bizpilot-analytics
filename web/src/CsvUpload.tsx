import { useEffect, useRef, useState } from "react";
import { CircleAlert, FileUp, LoaderCircle } from "lucide-react";

type PreviewRow = {
  source_row: number; sale_date: string; product: string; category?: string; quantity: number;
  unit_price: string | null; revenue: string;
};
type CSVReport = {
  status: "preview" | "invalid" | "imported" | "already_imported";
  dataset_id: number | null; rows_inserted: number; rows_read: number; valid_rows: number;
  skipped_blank_rows: number; filename: string; currency: string; error_count: number;
  errors: { row: number | null; column: string; message: string }[];
  warnings: string[]; preview: PreviewRow[];
};

class UploadError extends Error {
  report?: CSVReport;
  constructor(message: string, report?: CSVReport) {
    super(message);
    this.report = report;
  }
}

export function CsvUpload({ disabled, onImported, onBusyChange }: {
  disabled: boolean;
  onImported: (datasetId: number) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [currency, setCurrency] = useState("USD");
  const [report, setReport] = useState<CSVReport | null>(null);
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<"idle" | "previewing" | "importing">("idle");
  const [progress, setProgress] = useState<number | null>(null);
  const request = useRef<XMLHttpRequest | null>(null);
  const mounted = useRef(true);
  const busy = phase !== "idle";

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; request.current?.abort(); };
  }, []);

  function reset() {
    setReport(null);
    setError("");
    setProgress(null);
  }

  async function upload(preview: boolean) {
    if (!file || busy) return;
    if (!file.name.toLowerCase().endsWith(".csv") || file.size > 5 * 1024 * 1024) {
      setError("Choose a .csv file no larger than 5 MiB.");
      return;
    }
    if (!/^[A-Z]{3}$/.test(currency)) {
      setError("Enter a three-letter currency code, such as USD.");
      return;
    }
    setPhase(preview ? "previewing" : "importing");
    onBusyChange(true);
    setProgress(0);
    setError("");
    if (preview) setReport(null);
    try {
      // XMLHttpRequest exposes real transfer progress. Validation and SQL work
      // continue after 100%, so we show a separate processing state at that point.
      const result = await new Promise<CSVReport>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        request.current = xhr;
        xhr.open("POST", `/api/upload/csv${preview ? "?preview=true" : ""}`);
        xhr.timeout = 60000;
        xhr.upload.onprogress = event => {
          if (mounted.current) setProgress(event.lengthComputable ? Math.round(event.loaded / event.total * 100) : null);
        };
        xhr.onload = () => {
          let body;
          try { body = JSON.parse(xhr.responseText); }
          catch { reject(new UploadError("The API returned an unreadable response. Check the local stack.")); return; }
          if (xhr.status < 200 || xhr.status >= 300) {
            reject(new UploadError(typeof body.detail === "string" ? body.detail : "The CSV could not be imported.",
              Array.isArray(body.errors) ? body : undefined));
          } else { resolve(body); }
        };
        xhr.onerror = () => reject(new UploadError("Could not reach the API. Check the local stack and retry."));
        xhr.ontimeout = () => reject(new UploadError("The request timed out. Refresh the data view, or retry the same file safely."));
        xhr.onabort = () => reject(new UploadError("Upload stopped."));
        const form = new FormData();
        form.append("file", file);
        form.append("currency", currency);
        xhr.send(form);
      });
      if (!mounted.current) return;
      setReport(result);
      if (!preview && result.dataset_id !== null) onImported(result.dataset_id);
    } catch (cause) {
      if (!mounted.current) return;
      setError(cause instanceof Error ? cause.message : "Upload failed. Please retry.");
      if (cause instanceof UploadError && cause.report) setReport(cause.report);
    } finally {
      request.current = null;
      if (mounted.current) {
        setPhase("idle");
        onBusyChange(false);
      }
    }
  }

  return <section className="csv-upload" aria-labelledby="csv-title" aria-busy={busy}>
    <div className="csv-heading"><FileUp size={23}/><div>
      <h3 id="csv-title">Import sales from CSV</h3>
      <p>Choose a file, review the cleaned preview, then confirm the import.</p>
    </div></div>
    <p className="data-note">Required: date, product, quantity, and revenue or unit_price. Optional: category, sku, currency. Dates: YYYY-MM-DD or YYYY/MM/DD.
      Maximum 5 MiB and 10,000 rows. <a href="/sales-example.csv" download>Download a fictional example</a>.</p>
    <form onSubmit={event => { event.preventDefault(); void upload(true); }}>
      <fieldset disabled={busy || disabled} className="upload-fields">
        <label>Sales CSV<input type="file" accept=".csv,text/csv" required
          onChange={event => { setFile(event.target.files?.[0] ?? null); reset(); }}/></label>
        <label className="currency-field">Currency<input type="text" value={currency} maxLength={3}
          pattern="[A-Za-z]{3}" required aria-describedby="currency-help"
          onChange={event => { setCurrency(event.target.value.toUpperCase()); reset(); }}/></label>
        <button className="secondary" type="submit" disabled={!file || busy || disabled}>Preview CSV</button>
      </fieldset>
    </form>
    <p id="currency-help" className="data-note">Use the file’s currency code. No currency conversion is performed.</p>
    {busy && <div className="upload-progress" role="status">
      <p><LoaderCircle size={15} className="animate-spin"/>{progress === 100
        ? phase === "previewing" ? "File received. Validating rows…" : "File received. Saving your dataset…"
        : `Uploading ${progress === null ? "file…" : `${progress}%`}`}</p>
      <progress max={100} value={progress ?? undefined} aria-label="File transfer progress"/>
    </div>}
    {error && <div className="problem" role="alert"><CircleAlert size={18}/>{error}</div>}
    {report?.error_count ? <div className="csv-errors" role="alert">
      <strong>{report.error_count} validation {report.error_count === 1 ? "error" : "errors"}. Nothing was inserted.</strong>
      <ul>{report.errors.map((issue, index) => <li key={index}>
        {issue.row === null ? "File" : `Line ${issue.row}`} · {issue.column}: {issue.message}
      </li>)}</ul>
      {report.error_count > report.errors.length && <p>Showing the first {report.errors.length} errors.</p>}
    </div> : null}
    {report && report.status !== "invalid" && <>
      {report.status === "preview" ? <div className="preview-heading">
        <strong>{report.valid_rows} rows validated · preview of the first {report.preview.length}</strong>
        <span>Nothing has been saved yet.</span>
      </div> : <p className="healthy upload-success" role="status">
        {report.status === "already_imported" ? "This file was already imported. No duplicate rows were added."
          : `Imported ${report.rows_inserted} sales rows successfully.`} Dataset ID: {report.dataset_id}.
      </p>}
      {report.warnings.map(warning => <p className="data-note" key={warning}>{warning}</p>)}
      {report.skipped_blank_rows > 0 && <p className="data-note">Skipped {report.skipped_blank_rows} fully blank rows.</p>}
      <div className="sales-table-scroll"><table className="sales-table preview-table">
        <caption>Cleaned preview · {report.filename} · {report.currency}</caption>
        <thead><tr><th scope="col">Date</th><th scope="col">Product</th><th scope="col">Category</th>
          <th scope="col" className="num">Quantity</th><th scope="col" className="num">Unit price</th>
          <th scope="col" className="num">Revenue</th></tr></thead>
        <tbody>{report.preview.map(row => <tr key={row.source_row}>
          <td>{row.sale_date}</td><td>{row.product}</td><td>{row.category ?? "Uncategorized"}</td>
          <td className="num">{row.quantity}</td><td className="num">{row.unit_price ?? "—"}</td>
          <td className="num">{row.revenue}</td>
        </tr>)}</tbody>
      </table></div>
      <p className="data-note">A dash means no unit price was supplied. Reported revenue is kept exactly as provided.</p>
      {report.status === "preview" && <button className="action confirm-import" type="button"
        disabled={busy || disabled} onClick={() => void upload(false)}>Confirm import · {report.valid_rows} rows</button>}
    </>}
  </section>;
}
