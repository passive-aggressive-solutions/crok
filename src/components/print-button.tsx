import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

/**
 * The one CROK Print control: printer icon + "Print", top-right of the page header.
 * Default opens the browser's own print dialog (window.print()), which lists the
 * computer's printers plus Save as PDF. Pass onClick to open a print preview first.
 */
export function PrintButton({
  onClick,
  className,
  testId,
  title = "Print",
  variant = "ghost",
}: {
  onClick?: () => void;
  className?: string;
  testId?: string;
  title?: string;
  variant?: "ghost" | "secondary";
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      title={title}
      className={cn("no-print print:hidden", className)}
      data-help="page-print"
      data-testid={testId}
      onClick={onClick ?? (() => window.print())}
    >
      <Printer className="size-4" />
      Print
    </Button>
  );
}
