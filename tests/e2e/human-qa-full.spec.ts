import { expect, test, type Page } from "@playwright/test";

const MOCK_USER = {
  id: "user-owner-1",
  email: "owner@vyapar.in",
  aud: "authenticated",
  role: "authenticated",
};

const MOCK_SHOP = {
  id: "shop-1",
  name: "Mani Medicals",
  slug: "mani-mm",
  gstin: "27AABCU9603R1ZM",
  state_code: "27",
  address: "Mumbai",
  phone: "9914299421",
  upi_id: "mani@okicici",
  show_brand_footer: true,
  daily_ai_scan_limit: 50,
  printer_paper_width: 80,
  auto_print_pos: false,
  invite_code: "MANI2026",
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
};

const MOCK_PRODUCTS = [
  {
    id: "prod-1",
    shop_id: "shop-1",
    name: "Dolo 650mg Strip",
    sku: "DOLO650",
    barcode: "8901234567890",
    hsn_code: "3004",
    category: "Pharma",
    salt_composition: "Paracetamol 650mg",
    tax_mode: "inclusive",
    gst_rate: 12,
    pack_unit: "STRIP",
    loose_unit: "TAB",
    conversion_factor: 15,
    reorder_level_base: 30,
    preferred_supplier_id: "party-sup-1",
    is_public_catalog: true,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  },
];

const MOCK_BATCHES = [
  {
    id: "batch-1",
    shop_id: "shop-1",
    product_id: "prod-1",
    batch_no: "B2601",
    expiry_date: "2027-12-31",
    mrp: 34,
    purchase_rate: 24,
    sale_rate: 32,
    qty_available_base: 45,
    is_active: true,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  },
];

const MOCK_PARTIES = [
  {
    id: "party-cust-1",
    shop_id: "shop-1",
    type: "customer",
    name: "Rahul Clinic",
    phone: "9876543210",
    gstin: null,
    state_code: "27",
    address: "Pune",
    credit_limit: 5000,
    opening_balance: 0,
    current_balance: 450,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  },
  {
    id: "party-sup-1",
    shop_id: "shop-1",
    type: "supplier",
    name: "Apollo Distributors",
    phone: "9811122233",
    gstin: "27AABCU9603R1ZM",
    state_code: "27",
    address: "Mumbai",
    credit_limit: 0,
    opening_balance: 0,
    current_balance: -1200,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  },
];

const MOCK_INVOICES = [
  {
    id: "inv-1",
    shop_id: "shop-1",
    invoice_no: "INV-26-27-00001",
    draft_client_id: null,
    idempotency_key: "idem-1",
    party_id: "party-cust-1",
    party_name_snapshot: "Rahul Clinic",
    party_gstin_snapshot: null,
    party_state_code: "27",
    shop_snapshot: {
      name: "Mani Medicals",
      gstin: "27AABCU9603R1ZM",
      state_code: "27",
      address: "Mumbai",
      phone: "9914299421",
      upi_id: "mani@okicici",
      show_brand_footer: true,
    },
    invoice_date: "2026-12-06",
    subtotal: 28.57,
    discount_total: 0,
    cgst_total: 1.71,
    sgst_total: 1.72,
    igst_total: 0,
    round_off: 0,
    grand_total: 32,
    payment_mode: "cash",
    amount_paid: 32,
    status: "posted",
    created_by: "user-owner-1",
    created_at: "2026-12-06T00:00:00Z",
  },
];

async function setupAuthenticatedMocks(page: Page) {
  const mockJwt =
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyLW93bmVyLTEiLCJleHAiOjk5OTk5OTk5OTl9.sig";

  await page.addInitScript(() => {
    // Deterministic no-camera environment so barcode modals fall back to the
    // manual code-entry workflow in headless CI.
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        enumerateDevices: async () => [],
        getUserMedia: async () => {
          throw new DOMException("No camera", "NotFoundError");
        },
      },
    });
  });

  await page.addInitScript(
    ({ user, jwt }) => {
      const session = {
        access_token: jwt,
        refresh_token: "mock-refresh-token",
        expires_in: 3600,
        expires_at: 9999999999,
        token_type: "bearer",
        user,
      };
      window.localStorage.setItem(
        "sb-rgwowdvsatfkqmapegdl-auth-token",
        JSON.stringify(session)
      );
    },
    { user: MOCK_USER, jwt: mockJwt }
  );

  await page.route("**/rest/v1/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([]),
    });
  });

  await page.route("**/auth/v1/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: MOCK_USER,
        access_token: mockJwt,
        refresh_token: "mock-refresh-token",
        expires_in: 3600,
        expires_at: 9999999999,
        token_type: "bearer",
      }),
    });
  });

  await page.route("**/auth/v1/user*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(MOCK_USER),
    });
  });

  await page.route("**/rest/v1/users_roles*", async (route) => {
    const roleObj = {
      id: "role-1",
      shop_id: "shop-1",
      user_id: "user-owner-1",
      role: "owner",
      full_name: "Mani PP",
      phone: "9914299421",
      is_active: true,
      created_at: "2026-12-01T00:00:00Z",
    };
    const isSingle = route
      .request()
      .headers()
      ["accept"]?.includes("vnd.pgrst.object+json");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(isSingle ? roleObj : [roleObj]),
    });
  });

  await page.route("**/rest/v1/shops*", async (route) => {
    const isSingle = route
      .request()
      .headers()
      ["accept"]?.includes("vnd.pgrst.object+json");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(isSingle ? MOCK_SHOP : [MOCK_SHOP]),
    });
  });

  await page.route("**/rest/v1/products*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(MOCK_PRODUCTS),
    });
  });

  await page.route("**/rest/v1/batches*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(MOCK_BATCHES),
    });
  });

  await page.route("**/rest/v1/parties*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(MOCK_PARTIES),
    });
  });

  await page.route("**/rest/v1/invoices*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(MOCK_INVOICES),
    });
  });

  await page.route("**/rest/v1/invoice_items*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        {
          id: "ii-1",
          invoice_id: "inv-1",
          product_id: "prod-1",
          batch_id: "batch-1",
          product_name_snapshot: "Dolo 650mg Strip",
          hsn_snapshot: "3004",
          qty_base: 1,
          free_qty_base: 0,
          unit_rate_base: 32,
          discount_percent: 0,
          gst_rate: 12,
          taxable_value: 28.57,
          cgst: 1.71,
          sgst: 1.72,
          igst: 0,
          line_total: 32,
        },
      ]),
    });
  });

  await page.route("**/rest/v1/rpc/create_sale_invoice*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        invoice_id: "inv-pos-1",
        invoice_no: "INV-26-27-00002",
        grand_total: 864,
        idempotent_replay: false,
      }),
    });
  });

  await page.route("**/functions/v1/manage-ai-config*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        provider: "gemini",
        baseUrl: null,
        model: "gemini-2.5-flash",
        hasCustomKey: false,
        keyLast4: null,
        usingFallbackDefault: true,
      }),
    });
  });

  await page.route("**/rest/v1/rpc/get_public_catalog*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        shop: { name: "Mani Medicals", phone: "9914299421" },
        products: [
          {
            id: "prod-1",
            name: "Dolo 650mg Strip",
            pack_unit: "STRIP",
            gst_rate: 12,
            sale_rate: 32,
            mrp: 34,
            in_stock: true,
          },
        ],
      }),
    });
  });
}

test.describe("Human-like interactive QA across all modules", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

  test("walks through Dashboard, Inventory, Billing, Invoices, Khata, Insights, Purchases, Field, Reports, Settings, and Catalog", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await setupAuthenticatedMocks(page);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(`PAGEERROR: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        errors.push(`CONSOLE_ERROR: ${msg.text()}`);
      }
    });

    // 1. Dashboard
    await page.goto("/dashboard/", { waitUntil: "networkidle" });
    await expect(page.getByText("Owner Command Center")).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

    // 2. Inventory: filter chips + Add Product modal open/close
    await page.goto("/inventory/", { waitUntil: "networkidle" });
    await expect(page.getByText("Smart FEFO Inventory")).toBeVisible();
    await page.getByRole("button", { name: "Low Stock" }).click();
    await page.getByRole("button", { name: "All" }).click();
    await page.getByRole("button", { name: "Add Product" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();

    // Loose-item label sheet (Code-39 SVG) opens and renders scannable labels
    await page.getByRole("button", { name: "Label" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(
      page.getByRole("img", { name: "Barcode 8901234567890" }).first()
    ).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();

    // 3. Billing: tap adds one full pack, bill discount auto-adjusts on scan,
    // manual barcode entry works without a camera, and checkout posts.
    await page.goto("/billing/", { waitUntil: "networkidle" });
    await expect(page.getByText("Billing Cart")).toBeVisible();
    await page.getByText("Dolo 650mg Strip").first().click();
    await expect(page.getByText("Billing Cart (1 items)")).toBeVisible();
    await expect(page.getByText(/15 TAB @ ₹32\.0000/)).toBeVisible();

    await page.locator("#bill-discount-value").fill("10");
    await expect(
      page.getByText(/Bill discount auto-applied: -₹48\.00/)
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Complete Bill • ₹432\.00/ })
    ).toBeVisible();

    await page.getByRole("button", { name: "Scan Barcode" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.locator("#manual-barcode-input").fill("8901234567890");
    await page.getByRole("button", { name: "Add Code" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    // Cart total grew to 30 TAB = ₹960 gross; 10% bill discount re-applies.
    await expect(
      page.getByText(/Bill discount auto-applied: -₹96\.00/)
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Complete Bill • ₹864\.00/ })
    ).toBeVisible();

    await page.getByRole("button", { name: /Complete Bill • ₹864\.00/ }).click();
    await expect(
      page.getByRole("heading", { name: "Invoice Posted" })
    ).toBeVisible();
    await expect(page.getByText("Synced to GST ledger")).toBeVisible();

    // 4. Invoices & Invoice Detail
    await page.goto("/invoices/", { waitUntil: "networkidle" });
    await expect(page.getByText("INV-26-27-00001")).toBeVisible();
    await page.goto("/invoice/?id=inv-1", { waitUntil: "networkidle" });
    await expect(
      page.getByRole("heading", { name: "INV-26-27-00001" })
    ).toBeVisible();

    // 5. Smart Khata: switch tabs
    await page.goto("/khata/", { waitUntil: "networkidle" });
    await expect(page.getByText("Rahul Clinic")).toBeVisible();
    await page.getByRole("button", { name: "Supplier Payables" }).click();
    await expect(page.getByText("Apollo Distributors")).toBeVisible();

    // 6. Insights: switch tabs
    await page.goto("/insights/", { waitUntil: "networkidle" });
    await expect(page.getByText("Alerts & AI Reorder Engine")).toBeVisible();
    await page.getByRole("button", { name: /Reorder POs/i }).click();

    // 7. Purchase Scan: switch to Manual Entry & add row
    await page.goto("/purchases/scan/", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /Manual Purchase Entry/i }).click();
    await page.getByRole("button", { name: "Add Row" }).click();

    // 8. Field Orders & Deliveries
    await page.goto("/field/orders/", { waitUntil: "networkidle" });
    await expect(page.getByText("Field Sales & B2B Orders")).toBeVisible();
    await page.goto("/field/deliveries/", { waitUntil: "networkidle" });
    await expect(page.getByText("Delivery Dispatch & POD")).toBeVisible();

    // 9. Reports
    await page.goto("/reports/", { waitUntil: "networkidle" });
    await expect(page.getByText("GST Reports & Full Shop Backup")).toBeVisible();

    // 10. Settings: walk through all 5 tabs
    await page.goto("/settings/", { waitUntil: "networkidle" });
    await expect(page.getByText("Shop Profile & Thermal Printer")).toBeVisible();
    await page.getByRole("button", { name: "AI Config" }).click();
    await page.getByRole("button", { name: "Team & Roles" }).click();
    await page.getByRole("button", { name: "Security & PIN" }).click();
    await page.getByRole("button", { name: "About" }).click();
    await expect(page.getByText("Mani PP").first()).toBeVisible();

    // 11. Public B2B Catalog
    await page.goto("/catalog/?shop=mani-mm", { waitUntil: "networkidle" });
    await expect(page.getByText("Dolo 650mg Strip")).toBeVisible();

    expect(errors).toEqual([]);
  });
});
