import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { LoaderCircle } from "lucide-react";
import { Button } from "./ui/button";
import { errorText } from "../api";
export type Field = {
  name: string;
  label: string;
  type?: string;
  initial?: string;
  options?: { value: string; label: string }[];
  required?: boolean;
  min?: number;
  max?: number;
};
export function DataForm({
  fields,
  onSave,
  submit = "save",
  children,
}: {
  fields: Field[];
  onSave: (data: Record<string, any>) => Promise<void>;
  submit?: string;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState("");
  const shape: Record<string, z.ZodString> = {};
  for (const f of fields) {
    let v: z.ZodString = f.type === "email" ? z.string().email() : z.string();
    if (f.required && f.type !== "email") v = z.string().min(1, t("select"));
    if (f.type === "password")
      v = z
        .string()
        .min(f.name === "currentPassword" ? 1 : 12)
        .max(128);
    shape[f.name] = v;
  }
  const form = useForm<Record<string, string>>({
    resolver: zodResolver(z.object(shape)),
    defaultValues: Object.fromEntries(
      fields.map((f) => [f.name, f.initial ?? ""]),
    ),
  });
  return (
    <form
      className="data-form"
      onSubmit={form.handleSubmit(async (values) => {
        try {
          setError("");
          await onSave(values);
        } catch (e) {
          setError(errorText(e));
        }
      })}
    >
      {fields.map((f) => (
        <label key={f.name}>
          {t(f.label)}
          {f.options ? (
            <select {...form.register(f.name)} required={f.required}>
              <option value="">{t("select")}</option>
              {f.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          ) : f.type === "textarea" ? (
            <textarea {...form.register(f.name)} rows={3} />
          ) : (
            <input
              {...form.register(f.name)}
              type={f.type || "text"}
              required={f.required}
              min={f.min}
              max={f.max}
              autoComplete={f.type === "password"
                ? f.name === "currentPassword" ? "current-password" : "new-password"
                : undefined}
            />
          )}{" "}
          {form.formState.errors[f.name] && (
            <small className="error">
              {String(form.formState.errors[f.name]?.message)}
            </small>
          )}
        </label>
      ))}
      {children}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <Button disabled={form.formState.isSubmitting}>
        {form.formState.isSubmitting && (
          <LoaderCircle size={16} className="spin" />
        )}
        {t(submit)}
      </Button>
    </form>
  );
}
