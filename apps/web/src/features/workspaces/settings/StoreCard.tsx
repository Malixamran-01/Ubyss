import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../../lib/api";
import { Button, Card, ErrorNote, Field, Input, Select } from "../../../ui";

export function StoreCard({ id }: { id: string }) {
  const [table, setTable] = useState("memory");
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [confirm, setConfirm] = useState(false);
  const qc = useQueryClient();
  const valid = /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(table);
  const queryKey = ["store", id, table];
  const list = useQuery({ queryKey, queryFn: () => api.store(id, table), enabled: valid });
  const rows = list.data?.result ?? [];
  function choose(k: string) {
    setKey(k);
    setConfirm(false);
    const row = rows.find(r => r.key === k);
    setValue(row ? JSON.stringify(row.value) : "");
  }
  const save = useMutation({
    mutationFn: async (operation: "set" | "delete") => {
      let data: unknown = value;
      try { data = JSON.parse(value); } catch { /* text */ }
      await api.changeRecord(id, table, { operation, key, value: data });
      await qc.invalidateQueries({ queryKey });
    },
    onSuccess: () => choose(""),
  });
  const existing = rows.some(r => r.key === key);
  return <Card as="section" className="flex flex-col gap-3 p-5">
    <h2 className="m-0 text-[15px] font-medium">Workspace store</h2>
    <fieldset disabled={save.isPending} className="m-0 grid min-w-0 gap-3 border-0 p-0 md:grid-cols-2">
      <Field label="Table" htmlFor="store-table" help="Use letters, numbers, underscores and hyphens. Start with a letter. Each workspace holds up to 500 records.">
        <Input id="store-table" value={table} maxLength={48} onChange={e => { setTable(e.target.value); choose(""); }} />
      </Field>
      <Field label="Record" htmlFor="store-record">
        <Select id="store-record" value={existing ? key : ""} onChange={e => choose(e.target.value)}>
          <option value="">New record</option>
          {rows.map(row => <option key={row.key} value={row.key}>{row.key}</option>)}
        </Select>
      </Field>
      <Field label="Key" htmlFor="store-key">
        <Input id="store-key" value={key} maxLength={128} onChange={e => { setKey(e.target.value); setConfirm(false); }} />
      </Field>
      <Field label="Value" htmlFor="store-value" help="Text or JSON, up to 8 KB. Workflows can read these values. Keep secrets in Connections.">
        <Input id="store-value" value={value} onChange={e => setValue(e.target.value)} />
      </Field>
    </fieldset>
    <ErrorNote error={list.error ?? save.error} />
    <div className="flex flex-wrap items-center gap-2">
      {confirm ? <>
        <span className="text-sm">Delete {key} from {table} permanently?</span>
        <Button variant="secondary" onClick={() => setConfirm(false)}>Cancel</Button>
        <Button variant="secondary" disabled={save.isPending} onClick={() => save.mutate("delete")}>Delete permanently</Button>
      </> : <>
        <Button variant="secondary" disabled={!valid || !key.trim() || !list.data || save.isPending} onClick={() => save.mutate("set")}>{existing ? "Update record" : "Add record"}</Button>
        {existing && <Button variant="secondary" onClick={() => setConfirm(true)}>Delete</Button>}
      </>}
    </div>
  </Card>;
}
