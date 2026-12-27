import { createFileRoute } from "@tanstack/react-router";
import { TimeSheet } from "@/components/time-sheet";

export const Route = createFileRoute("/time/")({ component: TimeSheet });
