"use client";

import React, { useState } from "react";
import { Button, Input, Modal, Select } from "@/components/ui";
import { createParty } from "@/lib/services/partyService";
import { GSTIN_REGEX, INDIAN_STATE_CODE_REGEX } from "@/lib/validators/shop";
import type { Party, PartyType } from "@/types/database";

export interface QuickPartyModalProps {
  open: boolean;
  onClose: () => void;
  shopId: string;
  defaultType?: PartyType;
  onCreated: (party: Party) => void;
}

export function QuickPartyModal({
  open,
  onClose,
  shopId,
  defaultType = "customer",
  onCreated,
}: QuickPartyModalProps) {
  const [name, setName] = useState("");
  const [type, setType] = useState<PartyType>(defaultType);
  const [phone, setPhone] = useState("");
  const [gstin, setGstin] = useState("");
  const [stateCode, setStateCode] = useState("27");
  const [creditLimit, setCreditLimit] = useState("0");
  const [openingBalance, setOpeningBalance] = useState("0");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    if (name.trim().length < 2) {
      setError("Party name must be at least 2 characters.");
      return;
    }
    const cleanGstin = gstin.trim().toUpperCase();
    if (cleanGstin && !GSTIN_REGEX.test(cleanGstin)) {
      setError("Invalid 15-character GSTIN format.");
      return;
    }
    if (stateCode.trim() && !INDIAN_STATE_CODE_REGEX.test(stateCode.trim())) {
      setError("State code must be 2 digits (01–38).");
      return;
    }

    setSaving(true);
    try {
      const party = await createParty(shopId, {
        name,
        type,
        phone: phone.trim() || null,
        gstin: cleanGstin || null,
        state_code: stateCode.trim() || null,
        credit_limit: Number(creditLimit) || 0,
        opening_balance: Number(openingBalance) || 0,
      });
      setName("");
      setPhone("");
      setGstin("");
      setCreditLimit("0");
      setOpeningBalance("0");
      onCreated(party);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save party");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Quick Add Party">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            label="Party / Firm Name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Apollo Distributors"
          />
          <Select
            label="Party Type"
            value={type}
            onChange={(e) => setType(e.target.value as PartyType)}
            options={[
              { value: "customer", label: "Customer" },
              { value: "supplier", label: "Supplier" },
              { value: "both", label: "Both" },
            ]}
          />
          <Input
            label="Phone"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="9876543210"
          />
          <Input
            label="State Code"
            maxLength={2}
            value={stateCode}
            onChange={(e) => setStateCode(e.target.value)}
            placeholder="27"
          />
          <Input
            label="GSTIN (Optional)"
            value={gstin}
            onChange={(e) => setGstin(e.target.value.toUpperCase())}
            placeholder="27AABCU9603R1ZM"
          />
          <Input
            label="Credit Limit (₹)"
            type="number"
            min={0}
            value={creditLimit}
            onChange={(e) => setCreditLimit(e.target.value)}
          />
          <Input
            label="Opening Balance (₹)"
            type="number"
            step="0.01"
            value={openingBalance}
            onChange={(e) => setOpeningBalance(e.target.value)}
          />
        </div>
        {error ? (
          <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={saving}>
            Save Party
          </Button>
        </div>
      </form>
    </Modal>
  );
}
