(() => {
  const DRAFT_STORAGE_KEY = "lex_bills_medha_drafts_v1";

  function isUnlocked() {
    return document.documentElement.classList.contains("lc-unlocked");
  }

  function normalizeDraftPayload(raw) {
    if (!raw || typeof raw !== "object") {
      throw new Error("Draft payload must be a JSON object.");
    }

    const clientName = String(raw.client_name || "").trim();
    const matterRef = String(raw.matter_ref || "").trim();
    const currency = String(raw.currency || "INR").trim().toUpperCase() || "INR";
    const notes = String(raw.notes || "").trim();

    if (!clientName) throw new Error("Missing client_name in draft payload.");
    if (!matterRef) throw new Error("Missing matter_ref in draft payload.");

    const rawItems = Array.isArray(raw.items) ? raw.items : [];
    const items = rawItems
      .map((item) => {
        const description = String(item?.description || "").trim();
        const amount = Number(item?.amount);
        const quantity = item?.quantity === undefined ? 1 : Number(item.quantity);
        if (
          !description ||
          !Number.isFinite(amount) ||
          amount <= 0 ||
          !Number.isFinite(quantity) ||
          quantity <= 0
        ) {
          return null;
        }
        return {
          description,
          amount: Number(amount.toFixed(2)),
          quantity: Number(quantity.toFixed(2)),
          line_total: Number((amount * quantity).toFixed(2)),
        };
      })
      .filter(Boolean);

    if (!items.length) {
      throw new Error("Draft payload requires at least one valid line item.");
    }

    const computedTotal = Number(
      items.reduce((sum, item) => sum + item.line_total, 0).toFixed(2)
    );

    return {
      id: raw.draft_id || `medha-${Date.now()}`,
      source: "MEDHA",
      repo: raw.repo || "Lex-Consuasor/lex-bills",
      status: "draft_pending_approval",
      finalized: false,
      approved: false,
      bill_number: null,
      client_name: clientName,
      matter_ref: matterRef,
      currency,
      total: Number.isFinite(Number(raw.total))
        ? Number(Number(raw.total).toFixed(2))
        : computedTotal,
      computed_total: computedTotal,
      notes,
      items,
      imported_at: new Date().toISOString(),
    };
  }

  function readDraftQueue() {
    if (!isUnlocked()) return [];
    try {
      const parsed = JSON.parse(localStorage.getItem(DRAFT_STORAGE_KEY) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function writeDraftQueue(drafts) {
    localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(drafts));
  }

  function stageMedhaDraft(rawPayload, { onStage } = {}) {
    if (!isUnlocked()) {
      throw new Error("Unlock lex-bills before importing MEDHA drafts.");
    }

    const draft = normalizeDraftPayload(rawPayload);
    const queue = readDraftQueue();
    const existingIdx = queue.findIndex((d) => d.id === draft.id);
    if (existingIdx >= 0) {
      queue[existingIdx] = draft;
    } else {
      queue.unshift(draft);
    }
    writeDraftQueue(queue);
    renderDraftQueue();

    if (typeof onStage === "function") {
      onStage(draft);
    }
    return draft;
  }

  async function fetchAndStageMedhaDraft({ apiBase, token, draftRequest, onStage }) {
    if (!isUnlocked()) {
      throw new Error("Unlock lex-bills before importing MEDHA drafts.");
    }

    const base = String(apiBase || "").trim().replace(/\/+$/, "");
    if (!base) throw new Error("MEDHA API base URL is required.");

    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    if (token && String(token).trim()) {
      const clean = String(token).trim();
      headers.Authorization = `Bearer ${clean}`;
      headers["X-Medha-Token"] = clean;
    }

    const res = await fetch(`${base}/api/v1/lex-consuasor/bills/draft`, {
      method: "POST",
      headers,
      body: JSON.stringify(draftRequest),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.detail || `Draft HTTP ${res.status}`);
    }

    return stageMedhaDraft(
      {
        ...draftRequest,
        ...data,
        items: draftRequest.items,
        status: "draft_pending_approval",
        finalized: false,
        approved: false,
      },
      { onStage }
    );
  }

  function renderDraftQueue() {
    const listEl = document.getElementById("medha-draft-list");
    if (!listEl) return;

    if (!isUnlocked()) {
      listEl.replaceChildren();
      return;
    }

    const drafts = readDraftQueue();
    listEl.replaceChildren();
    if (!drafts.length) {
      const empty = document.createElement("div");
      empty.className = "f-hint";
      empty.textContent = "No staged MEDHA drafts.";
      listEl.appendChild(empty);
      return;
    }

    for (const draft of drafts) {
      const row = document.createElement("div");
      row.className = "sb-row";
      row.textContent = `${draft.client_name} · ${draft.matter_ref} · ${draft.currency} ${draft.total} (draft)`;
      listEl.appendChild(row);
    }
  }

  function bindUI() {
    const panel = document.getElementById("medha-draft-panel");
    const jsonInput = document.getElementById("medha-draft-json");
    const apiInput = document.getElementById("medha-draft-api");
    const tokenInput = document.getElementById("medha-draft-token");
    const stageBtn = document.getElementById("btn-stage-medha-draft");
    const fetchBtn = document.getElementById("btn-fetch-medha-draft");
    const statusEl = document.getElementById("medha-draft-status");

    if (!panel) return;

    const setStatus = (msg) => {
      if (statusEl) statusEl.textContent = msg;
    };

    const syncVisibility = () => {
      const unlocked = isUnlocked();
      panel.hidden = !unlocked;
      if (unlocked) {
        renderDraftQueue();
      }
    };

    if (stageBtn && jsonInput) {
      stageBtn.addEventListener("click", () => {
        try {
          const parsed = JSON.parse(jsonInput.value);
          const draft = stageMedhaDraft(parsed);
          setStatus(`Staged ${draft.id} as draft_pending_approval.`);
        } catch (err) {
          setStatus(err instanceof Error ? err.message : "Invalid draft JSON.");
        }
      });
    }

    if (fetchBtn && jsonInput) {
      fetchBtn.addEventListener("click", async () => {
        try {
          const draftRequest = JSON.parse(jsonInput.value);
          const draft = await fetchAndStageMedhaDraft({
            apiBase: apiInput ? apiInput.value : "",
            token: tokenInput ? tokenInput.value : "",
            draftRequest,
          });
          setStatus(`Fetched & staged ${draft.id} (not finalized).`);
        } catch (err) {
          setStatus(err instanceof Error ? err.message : "Failed to fetch draft.");
        }
      });
    }

    const observer = new MutationObserver(syncVisibility);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    syncVisibility();
  }

  window.LexBillsMedhaDraft = {
    stage: stageMedhaDraft,
    fetchAndStage: fetchAndStageMedhaDraft,
    list: readDraftQueue,
    clear: () => {
      if (!isUnlocked()) return;
      localStorage.removeItem(DRAFT_STORAGE_KEY);
      renderDraftQueue();
    },
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindUI);
  } else {
    bindUI();
  }
})();
