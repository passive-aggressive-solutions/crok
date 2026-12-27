import type { ManufacturingDeskId } from "@/lib/manufacturing/menu";
import { ReceivingDesk } from "@/components/receiving-desk";
import { ShippingDesk } from "@/components/shipping-desk";
import { WorkOrderDesk } from "@/components/work-order-desk";

export function ManufacturingDesk({ moduleId }: { moduleId: ManufacturingDeskId }) {
  if (moduleId === "manufacture") return <WorkOrderDesk />;
  if (moduleId === "receiving") return <ReceivingDesk />;
  return <ShippingDesk />;
}
