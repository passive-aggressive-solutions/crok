import { useQuery } from "@tanstack/react-query";
import { DEFAULT_MY_ACCESS, myAccess, type MyAccess } from "@/lib/access";
import {
  canOpenScreen,
  objectMode,
  screenByNo,
  screenForPath,
  type AppScreen,
  type ObjectMode,
  type ScreenObjectId,
} from "@/lib/screens";

export function useMyAccess(): MyAccess {
  const q = useQuery({
    queryKey: ["my-access"],
    queryFn: () => myAccess(),
    staleTime: 30_000,
  });
  return q.data ?? DEFAULT_MY_ACCESS;
}

export function useScreen(screenNo: number) {
  const my = useMyAccess();
  const screen = screenByNo(screenNo);
  const open = screen
    ? canOpenScreen(
        { isOwner: my.isOwner, isDeveloper: my.isDeveloper, role: my.role, access: my.access, grants: my.grants, installOps: my.installOps },
        screen,
      )
    : my.isDeveloper;
  function mode(objectId: ScreenObjectId): ObjectMode {
    return objectMode(
      { isOwner: my.isOwner, isDeveloper: my.isDeveloper, grants: my.grants },
      screenNo,
      objectId,
    );
  }
  return { my, screen, open, mode };
}

export function useScreenForPath(pathname: string): AppScreen | undefined {
  return screenForPath(pathname);
}
