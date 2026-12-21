import { supabase } from "@/lib/supabase";
import { getActiveFarmId } from "@/lib/storage";
import { getCurrentLocalReadOwnership } from "./localReadBoundary";
import { db } from "./db";
import type { Gesture } from "./types";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
}
const same = (left: unknown, right: unknown) => JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));

/** Recover only a complete physical pair with unchanged authoritative inputs. */
export async function recoverLegacyPhysicalWithdrawal(gesture: Gesture): Promise<boolean> {
  const ops = await db.queue_ops.where("client_tx_id").equals(gesture.client_tx_id).toArray();
  if (ops.length !== 2 || gesture.operation_results?.length || getActiveFarmId() !== gesture.fazenda_id) return false;
  const ownership = await getCurrentLocalReadOwnership();
  if (ownership.status !== "OWNED" || !ownership.currentUserId) return false;
  const membership = await supabase.from("user_fazendas").select("role")
    .eq("fazenda_id", gesture.fazenda_id).eq("user_id", ownership.currentUserId).is("deleted_at", null).maybeSingle();
  if (membership.error || !["owner", "manager"].includes(membership.data?.role ?? "")) return false;
  const link = ops.find(op => op.table === "sociedade_animais" && op.action === "UPDATE");
  const animal = ops.find(op => op.table === "animais" && op.action === "UPDATE");
  if (!link || !animal || link.record?.fazenda_id !== gesture.fazenda_id || animal.record?.fazenda_id !== gesture.fazenda_id ||
      link.record?.status !== "encerrado" || link.record?.motivo_saida !== "retirada_sociedade" ||
      animal.record?.status !== "retirado" || animal.record?.payload?.physicalRemoval !== true ||
      animal.record.payload.sociedadeAnimalId !== link.record.id || !Number.isSafeInteger(animal.expected_revision) ||
      !link.before_snapshot || link.before_snapshot?.animal_id !== animal.record.id ||
      ops.some(op => op.sync_state === "REJECTED" || op.sync_state === "RECONCILE")) return false;
  const [remoteLink, remoteAnimal] = await Promise.all([
    supabase.from("sociedade_animais").select("*")
      .eq("fazenda_id", gesture.fazenda_id).eq("id", link.record.id).maybeSingle(),
    supabase.from("animais").select("id,fazenda_id,status,deleted_at,revision")
      .eq("fazenda_id", gesture.fazenda_id).eq("id", animal.record.id).maybeSingle(),
  ]);
  if (remoteLink.error || remoteAnimal.error || !remoteLink.data || !remoteAnimal.data ||
      remoteLink.data.status !== "ativo" || remoteLink.data.deleted_at || remoteLink.data.animal_id !== animal.record.id ||
      !same(remoteLink.data, link.before_snapshot) || remoteAnimal.data.status !== "ativo" ||
      remoteAnimal.data.deleted_at || remoteAnimal.data.revision !== animal.expected_revision ||
      getActiveFarmId() !== gesture.fazenda_id) return false;
  if ((await supabase.auth.getSession()).data.session?.user.id !== ownership.currentUserId) return false;
  return db.transaction("rw", [db.queue_ops, db.queue_gestures, db.local_ownership], async () => {
    const current = await db.queue_ops.where("client_tx_id").equals(gesture.client_tx_id).toArray();
    const latest = await db.queue_gestures.get(gesture.client_tx_id);
    const owner = await db.local_ownership.get("local-session");
    if (!latest || latest.status !== "SYNCING" || latest.fazenda_id !== gesture.fazenda_id ||
        latest.operation_results?.length || JSON.stringify(current) !== JSON.stringify(ops) ||
        owner?.owner_user_id !== ownership.currentUserId || getActiveFarmId() !== gesture.fazenda_id) return false;
    await db.queue_ops.update(link.client_op_id, {
      record: { ...link.record, payload: { ...link.record.payload, physicalRemoval: true, legacyExpectedBefore: link.before_snapshot } },
      sync_state: "PENDING", blocked_reason: undefined, next_attempt_at: undefined,
    });
    await db.queue_ops.update(animal.client_op_id, { sync_state: "PENDING", blocked_reason: undefined, next_attempt_at: undefined });
    await db.queue_gestures.update(gesture.client_tx_id, { status: "PENDING", last_error: undefined, next_attempt_at: undefined });
    return true;
  });
}

/** Explicit operator decision; ambiguous records are never resolved automatically. */
export async function confirmLegacyPatrimonialWithdrawal(farmId: string, txId: string): Promise<void> {
  const ownership = await getCurrentLocalReadOwnership();
  if (ownership.status !== "OWNED" || !ownership.currentUserId || getActiveFarmId() !== farmId)
    throw new Error("WITHDRAWAL_REVIEW_CONTEXT_CHANGED");
  const membership = await supabase.from("user_fazendas").select("role")
    .eq("fazenda_id", farmId).eq("user_id", ownership.currentUserId).is("deleted_at", null).maybeSingle();
  if (membership.error || !["owner", "manager"].includes(membership.data?.role ?? ""))
    throw new Error("WITHDRAWAL_REVIEW_FORBIDDEN");
  const gesture = await db.queue_gestures.get(txId);
  const ops = await db.queue_ops.where("client_tx_id").equals(txId).toArray();
  const op = ops[0];
  if (!gesture || gesture.fazenda_id !== farmId || gesture.status !== "PENDING" ||
      gesture.last_error !== "WITHDRAWAL_LEGACY_REVIEW_REQUIRED" || gesture.operation_results?.length ||
      ops.length !== 1 || op.table !== "sociedade_animais" || op.action !== "UPDATE" ||
      op.record?.fazenda_id !== farmId || op.record?.motivo_saida !== "retirada_sociedade" ||
      op.record?.status !== "encerrado" || !op.before_snapshot)
    throw new Error("WITHDRAWAL_REVIEW_MANUAL_REQUIRED");
  const remote = await supabase.from("sociedade_animais").select("*")
    .eq("fazenda_id", farmId).eq("id", op.record.id).maybeSingle();
  if (remote.error || !remote.data || remote.data.status !== "ativo" || remote.data.deleted_at ||
      !same(remote.data, op.before_snapshot) || remote.data.client_op_id === op.client_op_id ||
      getActiveFarmId() !== farmId) throw new Error("WITHDRAWAL_REVIEW_REMOTE_CHANGED");
  if ((await supabase.auth.getSession()).data.session?.user.id !== ownership.currentUserId)
    throw new Error("WITHDRAWAL_REVIEW_CONTEXT_CHANGED");
  await db.transaction("rw", [db.queue_ops, db.queue_gestures, db.local_ownership], async () => {
    const latest = await db.queue_gestures.get(txId);
    const current = await db.queue_ops.where("client_tx_id").equals(txId).toArray();
    const owner = await db.local_ownership.get("local-session");
    if (!latest || latest.fazenda_id !== farmId || latest.status !== "PENDING" ||
        latest.last_error !== "WITHDRAWAL_LEGACY_REVIEW_REQUIRED" || JSON.stringify(current) !== JSON.stringify(ops) ||
        owner?.owner_user_id !== ownership.currentUserId || getActiveFarmId() !== farmId) throw new Error("WITHDRAWAL_REVIEW_CONTEXT_CHANGED");
    await db.queue_ops.update(op.client_op_id, { record: { ...op.record,
      payload: { ...op.record.payload, physicalRemoval: false, legacyExpectedBefore: op.before_snapshot } },
      sync_state: "PENDING", blocked_reason: undefined, next_attempt_at: undefined });
    await db.queue_gestures.update(txId, { status: "PENDING", last_error: undefined, next_attempt_at: undefined });
  });
}
