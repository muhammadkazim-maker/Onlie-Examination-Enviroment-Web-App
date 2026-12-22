import * as React from "react";
import { cn } from "@/lib/utils";

export interface DataTableProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
}

export function DataTableContainer({
  className,
  children,
  ...props
}: DataTableProps) {
  return (
    <div
      className={cn(
      "overflow-x-auto rounded-[14px] border border-border bg-card shadow-[var(--shadow-resting)]",
        className
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export function DataTable({
  className,
  ...props
}: React.TableHTMLAttributes<HTMLTableElement>) {
  return (
    <table
      className={cn("w-full min-w-[640px] border-collapse text-left text-sm", className)}
      {...props}
    />
  );
}

export function DataTableHead({
  className,
  ...props
}: React.HTMLAttributes<HTMLTableSectionElement>) {
  return (
    <thead
      className={cn(
      "border-b border-border bg-muted/60 text-xs font-semibold uppercase tracking-wide text-muted-foreground",
        className
      )}
      {...props}
    />
  );
}

export function DataTableRow({
  className,
  ...props
}: React.HTMLAttributes<HTMLTableRowElement>) {
  return (
    <tr
      className={cn(
      "border-b border-border last:border-b-0 transition-colors duration-[160ms] hover:bg-muted/40",
        className
      )}
      {...props}
    />
  );
}

export function DataTableHeaderCell({
  className,
  ...props
}: React.ThHTMLAttributes<HTMLTableCellElement>) {
  return <th className={cn("px-4 py-3 font-semibold", className)} {...props} />;
}

export function DataTableCell({
  className,
  ...props
}: React.TdHTMLAttributes<HTMLTableCellElement>) {
  return <td className={cn("px-4 py-3.5 align-middle", className)} {...props} />;
}
