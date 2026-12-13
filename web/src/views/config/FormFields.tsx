import { type ReactNode } from "react";

import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <Label className="grid min-w-0 items-center gap-2 leading-normal sm:grid-cols-[minmax(0,1fr)_minmax(220px,40%)] sm:gap-8">
      <span className="min-w-0">
        {label}
        {hint && <span className="mt-1 block text-xs leading-relaxed font-normal text-muted-foreground">{hint}</span>}
      </span>
      <span className="block min-w-0 font-normal">{children}</span>
    </Label>
  );
}

export function ToggleRow({ label, hint, checked, onChange }: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <Label className="flex items-center justify-between gap-4 leading-normal">
      <span>
        {label}
        {hint && <span className="mt-1 block text-xs leading-relaxed font-normal text-muted-foreground">{hint}</span>}
      </span>
      <Switch aria-label={label} checked={checked} onCheckedChange={onChange} />
    </Label>
  );
}

export function SelectRow({ value, onChange, options }: {
  value: string;
  onChange: (v: string) => void;
  options: [string, string][];
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map(([v, l]) => (
          <SelectItem key={v} value={v}>{l}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
