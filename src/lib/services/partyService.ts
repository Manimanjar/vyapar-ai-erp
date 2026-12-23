import { offlineDb } from "@/lib/offline/db";
import { syncEngine } from "@/lib/offline/syncEngine";
import { getSupabaseClient } from "@/lib/supabase/client";
import { fetchAllRows, type RangeQuery } from "@/lib/supabase/fetchAll";
import type { Party, PartyType } from "@/types/database";

export interface CreatePartyInput {
  type: PartyType;
  name: string;
  phone?: string | null;
  gstin?: string | null;
  state_code?: string | null;
  address?: string | null;
  credit_limit?: number;
  opening_balance?: number;
}

export async function syncPartiesFromSupabase(shopId: string): Promise<Party[]> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return offlineDb.parties.where("shop_id").equals(shopId).toArray();
  }

  let data: Party[] | null = null;
  try {
    data = await fetchAllRows<Party>(
      () =>
        supabase
          .from("parties")
          .select("*")
          .eq("shop_id", shopId)
          .order("name", { ascending: true })
          .order("id", { ascending: true }) as unknown as RangeQuery<Party>
    );
  } catch {
    data = null;
  }

  if (!data) {
    return offlineDb.parties.where("shop_id").equals(shopId).toArray();
  }

  const typed = data;
  // Keep locally created parties still awaiting sync (offline-first).
  const queued = await offlineDb.syncQueue
    .where("status")
    .anyOf(["pending", "syncing", "conflict", "failed"])
    .filter((q) => q.operationType === "create_party")
    .toArray();
  const pendingIds = new Set(
    queued
      .map((q) => (q.payload as { party_id?: string }).party_id)
      .filter((id): id is string => Boolean(id))
  );
  const preserved = pendingIds.size
    ? (
        await offlineDb.parties.where("shop_id").equals(shopId).toArray()
      ).filter((p) => pendingIds.has(p.id))
    : [];
  const merged = new Map(typed.map((p) => [p.id, p]));
  for (const p of preserved) merged.set(p.id, p);
  await offlineDb.transaction("rw", offlineDb.parties, async () => {
    await offlineDb.parties.where("shop_id").equals(shopId).delete();
    if (merged.size > 0) {
      await offlineDb.parties.bulkPut(Array.from(merged.values()));
    }
  });
  return Array.from(merged.values()).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
}

export async function listParties(
  shopId: string,
  typeFilter?: PartyType
): Promise<Party[]> {
  const all = await offlineDb.parties.where("shop_id").equals(shopId).toArray();
  if (!typeFilter) return all;
  return all.filter((p) => p.type === typeFilter || p.type === "both");
}

function isNetworkError(message: string | undefined): boolean {
  const msg = (message ?? "").toLowerCase();
  return (
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    msg.includes("network request failed") ||
    msg.includes("load failed") ||
    msg.includes("fetch failed") ||
    msg.includes("timeout") ||
    msg.includes("offline")
  );
}

export async function createParty(
  shopId: string,
  input: CreatePartyInput
): Promise<Party> {
  const supabase = getSupabaseClient();
  const online =
    typeof navigator === "undefined" ? true : navigator.onLine !== false;
  const opening = Number(input.opening_balance ?? 0);
  const nowIso = new Date().toISOString();
  const partyId = crypto.randomUUID();
  const localParty: Party = {
    id: partyId,
    shop_id: shopId,
    type: input.type,
    name: input.name.trim(),
    phone: input.phone?.trim() || null,
    gstin: input.gstin?.trim().toUpperCase() || null,
    state_code: input.state_code?.trim() || null,
    address: input.address?.trim() || null,
    credit_limit: Number(input.credit_limit ?? 0),
    opening_balance: opening,
    current_balance: opening,
    created_at: nowIso,
    updated_at: nowIso,
  };

  let fallbackToQueue = !supabase || !online;

  if (supabase && !fallbackToQueue) {
    try {
      const { data, error } = await supabase
        .from("parties")
        .insert({
          id: partyId,
          shop_id: shopId,
          type: localParty.type,
          name: localParty.name,
          phone: localParty.phone,
          gstin: localParty.gstin,
          state_code: localParty.state_code,
          address: localParty.address,
          credit_limit: localParty.credit_limit,
          opening_balance: localParty.opening_balance,
          current_balance: localParty.current_balance,
        })
        .select("*")
        .single();
      if (!error && data) {
        const saved = data as Party;
        await offlineDb.parties.put(saved);
        return saved;
      }
      if (error) {
        if (isNetworkError(error.message) || !online) {
          fallbackToQueue = true;
        } else {
          throw new Error(error.message ?? "Failed to create party");
        }
      } else {
        throw new Error("Failed to create party");
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (isNetworkError(message) || !online) {
        fallbackToQueue = true;
      } else {
        throw err;
      }
    }
  }

  if (fallbackToQueue) {
    await offlineDb.parties.put(localParty);
    await syncEngine.enqueue(
      "create_party",
      {
        shop_id: shopId,
        party_id: partyId,
        type: localParty.type,
        name: localParty.name,
        phone: localParty.phone,
        gstin: localParty.gstin,
        state_code: localParty.state_code,
        address: localParty.address,
        credit_limit: localParty.credit_limit,
        opening_balance: localParty.opening_balance,
      },
      `create-party-${partyId}`
    );
    return localParty;
  }

  throw new Error("Failed to create party");
}
