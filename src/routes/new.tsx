import { createFileRoute } from "@tanstack/react-router";
import { NewEstimateScreen } from "@/components/new-estimate";

export const Route = createFileRoute("/new")({ component: NewEstimateScreen });
