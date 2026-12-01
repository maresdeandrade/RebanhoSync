import { supabase } from "@/lib/supabase";
import { db, LOCAL_OWNERSHIP_KEY } from "@/lib/offline/db";
import { getCurrentLocalReadOwnership } from "@/lib/offline/localReadBoundary";

/** Cancels an import if auth changes, including A → B → A while an await is pending. */
export async function beginImportOwnership() {
  let userId: string | null = null;
  let changed = false;
  const observedBeforeCapture: (string | null)[] = [];
  const subscription = supabase.auth.onAuthStateChange?.((_event, session) => {
    const observed = session?.user.id ?? null;
    if (userId === null) observedBeforeCapture.push(observed);
    else if (observed !== userId) changed = true;
  })?.data.subscription;
  try {
    const initial = await getCurrentLocalReadOwnership();
    if (initial.status !== "OWNED" || !initial.currentUserId) throw new Error("IMPORT_OWNERSHIP_REQUIRED");
    userId = initial.currentUserId;
    if (observedBeforeCapture.some((observed) => observed !== userId)) changed = true;
    const assertSync = () => { if (changed) throw new Error("IMPORT_SESSION_CHANGED"); };
    const assertCurrent = async () => {
      assertSync();
      const current = await getCurrentLocalReadOwnership();
      assertSync();
      if (current.status !== "OWNED" || current.currentUserId !== userId) throw new Error("IMPORT_SESSION_CHANGED");
    };
    const assertTransactionOwner = async () => {
      assertSync();
      const owner = await db.local_ownership.get(LOCAL_OWNERSHIP_KEY);
      assertSync();
      if (owner?.owner_user_id !== userId) throw new Error("IMPORT_OWNERSHIP_CHANGED");
    };
    await assertCurrent();
    return { userId, assertSync, assertCurrent, assertTransactionOwner, close: () => subscription?.unsubscribe() };
  } catch (error) { subscription?.unsubscribe(); throw error; }
}
