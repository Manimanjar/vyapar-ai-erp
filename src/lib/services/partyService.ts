import { offlineDb } from "@/lib/offline/db";
import { getSupabaseClient } from "@/lib/supabase/client";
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

  const { data, error } = await supabase
    .from("parties")
    .select("*")
    .eq("shop_id", shopId)
    .order("name", { ascending: true });

  if (error || !data) {
    return offlineDb.parties.where("shop_id").equals(shopId).toArray();
  }

  const typed = data as Party[];
  await offlineDb.parties.where("shop_id").equals(shopId).delete();
  if (typed.length > 0) {
    await offlineDb.parties.bulkPut(typed);
  }
  return typed;
}

export async function listParties(
  shopId: string,
  typeFilter?: PartyType
): Promise<Party[]> {
  const all = await offlineDb.parties.where("shop_id").equals(shopId).toArray();
  if (!typeFilter) return all;
  return all.filter((p) => p.type === typeFilter || p.type === "both");
}

export async function createParty(
  shopId: string,
  input: CreatePartyInput
): Promise<Party> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    throw new Error("Supabase is not configured");
  }

  const opening = Number(input.opening_balance ?? 0);
  const { data, error } = await supabase
    .from("parties")
    .insert({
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
    })
    .select("*")
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? "Failed to create party");
  }

  const party = data as Party;
  await offlineDb.parties.put(party);
  return party;
}
