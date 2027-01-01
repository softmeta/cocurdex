import { useStore } from "jotai";
import { permissionsBySessionAtom } from "@/features/agent/permission";
import { planApprovalsBySessionAtom } from "@/features/agent/plan";
import { questionsBySessionAtom } from "@/features/agent/question";
import { sessionResultAttentionAtom, sessionsAtom } from "@/features/sessions";
import { desktopApi, useMountEffect } from "@/lib";

type Store = ReturnType<typeof useStore>;

const REFRESH_DELAY_MS = 250;
const WATCHED_AREAS = ["agent", "routines", "personal"];

/** Calls back, debounced, whenever something may have entered or left the inbox. */
export function watchInbox(store: Store, onChange: () => unknown) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const refresh = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void onChange();
    }, REFRESH_DELAY_MS);
  };
  const unsubscribers = [
    store.sub(sessionResultAttentionAtom, refresh),
    store.sub(permissionsBySessionAtom, refresh),
    store.sub(questionsBySessionAtom, refresh),
    store.sub(planApprovalsBySessionAtom, refresh),
    store.sub(sessionsAtom, refresh),
    desktopApi.onDataChanged((event) => {
      if (event.areas.some((area) => WATCHED_AREAS.includes(area))) {
        refresh();
      }
    }),
  ];
  return () => {
    if (timer) clearTimeout(timer);
    for (const unsubscribe of unsubscribers) unsubscribe();
  };
}

export function useInboxRevalidation(revalidate: () => unknown) {
  const store = useStore();
  useMountEffect(() => watchInbox(store, revalidate));
}
