import { useEffect, useState } from "react";

function read(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.cvd === "on";
}

/** True after Color-blind safe has painted this document. Split pages and pop-outs share the same attribute. */
export function useColorBlind(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const apply = () => setOn(read());
    apply();
    window.addEventListener("crok-theme", apply);
    return () => window.removeEventListener("crok-theme", apply);
  }, []);
  return on;
}
