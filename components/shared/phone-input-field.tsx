"use client";

import * as React from "react";
import type { CountryCode } from "libphonenumber-js";
import { CheckCircle2, Phone } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  getCountryDialOptions,
  normalizePhoneToE164,
} from "@/lib/validation";

interface PhoneInputFieldProps {
  id: string;
  label: string;
  value: string;
  country: CountryCode;
  onValueChange: (val: string) => void;
  onCountryChange: (code: CountryCode) => void;
  verified?: boolean;
  showVerificationBadge?: boolean;
  required?: boolean;
  placeholder?: string;
}

export function PhoneInputField({
  id,
  label,
  value,
  country,
  onValueChange,
  onCountryChange,
  verified,
  showVerificationBadge = false,
  required = true,
  placeholder = "300 1234567",
}: PhoneInputFieldProps) {
  const options = React.useMemo(() => getCountryDialOptions(), []);
  const preview = React.useMemo(
    () => (value.trim() ? normalizePhoneToE164(value, country) : null),
    [value, country]
  );

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={id} className="text-xs font-semibold text-foreground">
          {label}
          {required && <span className="ml-0.5 text-danger">*</span>}
        </Label>
        {showVerificationBadge && (
          <Badge variant={verified ? "success" : "warning"}>
            {verified ? "Verified" : "Unverified"}
          </Badge>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
        <select
          aria-label={`${label} country code`}
          value={country}
          onChange={(e) => onCountryChange(e.target.value as CountryCode)}
          className="h-11 w-full max-w-full sm:w-[165px] shrink-0 rounded-[10px] border border-border bg-card px-2.5 text-xs font-medium text-foreground shadow-xs outline-none transition-colors duration-160 focus:border-primary focus:ring-2 focus:ring-ring/25">
          {options.map((opt) => (
            <option key={opt.code} value={opt.code}>
              {opt.code} ({opt.dialCode}) · {opt.name}
            </option>
          ))}
        </select>

        <div className="relative min-w-0 flex-1">
          <Phone className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"/>
          <Input
            id={id}
            type="tel" inputMode="tel" required={required}
            placeholder={placeholder}
            value={value}
            onChange={(e) => onValueChange(e.target.value)}
            className="pl-9 font-mono text-sm"/>
        </div>
      </div>

      {preview && (
        <p
          className={`flex items-center gap-1.5 text-xs ${
            preview.valid ? "text-success-text" : "text-warning-text"}`}
        >
          {preview.valid ? (
            <>
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0"/>
              <span className="font-mono">{preview.e164}</span>
              <span>· Format valid</span>
            </>
          ) : (
            <span>{preview.error}</span>
          )}
        </p>
      )}
    </div>
  );
}
