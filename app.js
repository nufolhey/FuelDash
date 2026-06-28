(function () {
  "use strict";

  const seed = window.STO_SEED || {};
  const env = window.STO_ENV || {};
  const zoneColors = {
    A: "var(--zone-a)",
    B: "var(--zone-b)",
    C: "var(--zone-c)",
    D: "var(--zone-d)",
    E: "var(--zone-e)",
  };
  const chartColors = {
    mgo: "var(--brand2)",
    ulg: "var(--orange)",
    capacity: "var(--brand1)",
  };
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const storageKey = "sto-barge-dashboard-v1";
  const fmt = new Intl.NumberFormat("en-US");
  const oneDecimal = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
  const noteMetaLabels = {
    resort_name: "Resort",
    operating_status: "Status",
    owner: "Owner",
    operating_group: "Operating group",
    supplier: "Supplier",
    sap_code: "SAP code",
    onboard_priority: "Onboard priority",
    dhivehi_name: "Dhivehi name",
  };

  const state = {
    deliveries: [],
    vessels: [],
    source: "seed",
    pivot: "zone",
    selectedDeliveryId: "",
    map: {
      zoom: 1,
      centerX: null,
      centerY: null,
      width: 640,
      height: 900,
      dragging: false,
      dragStart: null,
    },
    filters: {
      zones: new Set(),
      vessels: new Set(),
      operatingGroups: new Set(),
      atolls: new Set(),
      terminals: new Set(),
      categories: new Set(),
      search: "",
    },
  };

  const api = makeSupabaseClient(env);

  document.addEventListener("DOMContentLoaded", init);

  async function init() {
    bindEvents();
    loadLocalFirst();
    renderAll();
    await refreshData();
  }

  function bindEvents() {
    $("#refreshBtn").addEventListener("click", refreshData);
    $("#themeToggle").addEventListener("click", () => applyTheme(currentTheme() === "dark" ? "light" : "dark"));
    $("#syncSeedBtn").addEventListener("click", seedRemoteDatabase);
    $("#clearFiltersBtn").addEventListener("click", clearFilters);
    $("#searchFilter").addEventListener("input", (event) => {
      state.filters.search = event.target.value.trim().toLowerCase();
      renderAll({ keepFilterOptions: true });
    });

    bindMultiSelect("#zoneFilter", state.filters.zones);
    bindVesselFilter();
    bindMultiSelect("#operatingGroupFilter", state.filters.operatingGroups);
    bindMultiSelect("#atollFilter", state.filters.atolls);
    bindMultiSelect("#terminalFilter", state.filters.terminals);
    bindMapEvents();

    $$('input[name="categoryFilter"]').forEach((input) => {
      input.addEventListener("change", () => {
        state.filters.categories = new Set(
          $$('input[name="categoryFilter"]:checked').map((item) => item.value)
        );
        renderAll({ keepFilterOptions: true });
      });
    });

    $$(".pivot-tab").forEach((button) => {
      button.addEventListener("click", () => {
        state.pivot = button.dataset.pivot;
        $$(".pivot-tab").forEach((item) => item.classList.toggle("active", item === button));
        renderPivotTable(filteredDeliveries());
      });
    });

    $("#newDeliveryBtn").addEventListener("click", () => {
      state.selectedDeliveryId = "";
      fillDeliveryForm(blankDelivery());
    });
    $("#deliveryForm").addEventListener("submit", saveDelivery);
    $("#deleteDeliveryBtn").addEventListener("click", deleteSelectedDelivery);

    $("#vesselForm").addEventListener("submit", saveVessel);
    $("#newVesselBtn").addEventListener("click", () => fillVesselForm(blankVessel()));
    updateThemeButton();
  }

  function bindMultiSelect(selector, targetSet) {
    $(selector).addEventListener("change", (event) => {
      targetSet.clear();
      [...event.target.selectedOptions].forEach((option) => targetSet.add(option.value));
      renderAll({ keepFilterOptions: true });
    });
  }

  function bindVesselFilter() {
    $("#vesselFilter").addEventListener("change", (event) => {
      state.filters.vessels.clear();
      [...event.target.selectedOptions].forEach((option) => state.filters.vessels.add(option.value));
      renderVesselFilterOptions();
      renderAll({ keepFilterOptions: true });
    });
    $("#vesselFilterSearch").addEventListener("input", renderVesselFilterOptions);
    $("#selectAllVesselsBtn").addEventListener("click", () => {
      vesselFilterValues()
        .filter((value) => vesselMatchesSearch(value))
        .forEach((value) => state.filters.vessels.add(value));
      renderVesselFilterOptions();
      renderAll({ keepFilterOptions: true });
    });
    $("#clearVesselsBtn").addEventListener("click", () => {
      state.filters.vessels.clear();
      renderVesselFilterOptions();
      renderAll({ keepFilterOptions: true });
    });
  }

  function bindMapEvents() {
    $("#mapZoomIn").addEventListener("click", () => setMapZoom(state.map.zoom * 1.28));
    $("#mapZoomOut").addEventListener("click", () => setMapZoom(state.map.zoom / 1.28));
    $("#mapZoomReset").addEventListener("click", resetMapView);

    const svg = $("#geoMap");
    svg.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        setMapZoom(state.map.zoom * (event.deltaY < 0 ? 1.18 : 1 / 1.18));
      },
      { passive: false }
    );
    svg.addEventListener("pointerdown", (event) => {
      state.map.dragging = true;
      state.map.dragStart = { x: event.clientX, y: event.clientY, centerX: state.map.centerX, centerY: state.map.centerY };
      svg.setPointerCapture(event.pointerId);
      svg.classList.add("dragging");
    });
    svg.addEventListener("pointermove", (event) => {
      if (!state.map.dragging || !state.map.dragStart) return;
      const viewW = state.map.width / state.map.zoom;
      const viewH = state.map.height / state.map.zoom;
      const rect = svg.getBoundingClientRect();
      const dx = ((event.clientX - state.map.dragStart.x) / Math.max(1, rect.width)) * viewW;
      const dy = ((event.clientY - state.map.dragStart.y) / Math.max(1, rect.height)) * viewH;
      state.map.centerX = state.map.dragStart.centerX - dx;
      state.map.centerY = state.map.dragStart.centerY - dy;
      applyMapViewBox();
    });
    svg.addEventListener("pointerup", (event) => endMapDrag(svg, event));
    svg.addEventListener("pointercancel", (event) => endMapDrag(svg, event));
  }

  function currentTheme() {
    return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
  }

  function applyTheme(theme) {
    const next = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    const store = browserStorage();
    if (store) store.setItem("stoTheme", next);
    updateThemeButton();
  }

  function updateThemeButton() {
    const button = $("#themeToggle");
    if (!button) return;
    const isDark = currentTheme() === "dark";
    button.setAttribute("aria-label", isDark ? "Switch to light mode" : "Switch to dark mode");
    const label = button.querySelector("b");
    if (label) label.textContent = isDark ? "Dark" : "Light";
  }

  function loadLocalFirst() {
    const local = readLocal();
    if (local) {
      state.deliveries = local.deliveries.map(normalizeDelivery);
      state.vessels = local.vessels.map(normalizeVessel);
      state.source = "local";
      setStatus("Local edits", "local");
      return;
    }
    state.deliveries = (seed.deliveries || []).map(normalizeDelivery);
    state.vessels = (seed.vessels || []).map(normalizeVessel);
    state.source = "seed";
    setStatus("Seed data", "local");
  }

  async function refreshData() {
    if (!api.enabled) {
      setStatus("Local seed", "local");
      renderAll();
      return;
    }
    try {
      setStatus("Connecting", "local");
      const [remoteDeliveries, remoteVessels] = await Promise.all([
        api.select("deliveries", "select=*&order=zone.asc,atoll.asc,island_name.asc"),
        api.select("vessels", "select=*&order=name.asc"),
      ]);

      if (remoteDeliveries.length || remoteVessels.length) {
        state.deliveries = remoteDeliveries.map(normalizeDelivery);
        state.vessels = remoteVessels.map(normalizeVessel);
        state.source = "supabase";
        const store = browserStorage();
        if (store) store.removeItem(storageKey);
        setStatus("Supabase connected", "connected");
      } else {
        state.deliveries = (seed.deliveries || []).map(normalizeDelivery);
        state.vessels = (seed.vessels || []).map(normalizeVessel);
        state.source = "seed";
        setStatus("Supabase empty", "local");
      }
      renderAll();
    } catch (error) {
      setStatus("Supabase error", "error");
      toast(`Supabase read failed: ${friendlyError(error)}`);
      renderAll();
    }
  }

  function renderAll(options = {}) {
    if (!options.keepFilterOptions) {
      renderFilterOptions();
    }
    renderEditorOptions();
    const rows = filteredDeliveries();
    renderKpis(rows);
    renderMap(rows);
    renderZoneChart(rows);
    renderPivotTable(rows);
    renderDetailTable(rows);
    renderVesselTable();
    if (!state.selectedDeliveryId) {
      fillDeliveryForm(rows[0] || blankDelivery());
    } else {
      const selected = state.deliveries.find((row) => row.id === state.selectedDeliveryId);
      fillDeliveryForm(selected || rows[0] || blankDelivery());
    }
  }

  function renderFilterOptions() {
    fillMultiSelect("#zoneFilter", Object.keys(seed.zones || zoneColors), state.filters.zones, zoneLabel);
    fillMultiSelect("#vesselFilter", vesselFilterValues(), state.filters.vessels);
    renderVesselFilterOptions();
    fillMultiSelect("#operatingGroupFilter", unique(state.deliveries.map((row) => row.operating_group)), state.filters.operatingGroups);
    fillMultiSelect("#atollFilter", unique(state.deliveries.map((row) => row.atoll)), state.filters.atolls);
    fillMultiSelect("#terminalFilter", unique(state.deliveries.map((row) => row.terminal)), state.filters.terminals);
  }

  function renderVesselFilterOptions() {
    const values = vesselFilterValues();
    const visible = values.filter((value) => vesselMatchesSearch(value));
    const list = $("#vesselFilterList");
    list.innerHTML = visible.length
      ? visible
          .map(
            (value) => `<label class="multi-check">
              <input type="checkbox" name="vesselMultiFilter" value="${escapeHtml(value)}" ${state.filters.vessels.has(value) ? "checked" : ""} />
              <span>${escapeHtml(value)}</span>
            </label>`
          )
          .join("")
      : `<div class="empty mini-empty">No vessels match.</div>`;

    $$('input[name="vesselMultiFilter"]', list).forEach((input) => {
      input.addEventListener("change", () => {
        if (input.checked) state.filters.vessels.add(input.value);
        else state.filters.vessels.delete(input.value);
        syncHiddenVesselSelect(values);
        updateVesselFilterSummary(values, visible.length);
        renderAll({ keepFilterOptions: true });
      });
    });
    syncHiddenVesselSelect(values);
    updateVesselFilterSummary(values, visible.length);
  }

  function vesselFilterValues() {
    return unique(state.deliveries.map((row) => row.delivery_vessel)).sort((a, b) => a.localeCompare(b));
  }

  function vesselMatchesSearch(value) {
    const query = $("#vesselFilterSearch").value.trim().toLowerCase();
    return !query || String(value).toLowerCase().includes(query);
  }

  function syncHiddenVesselSelect(values) {
    const select = $("#vesselFilter");
    select.innerHTML = values
      .map((value) => `<option value="${escapeHtml(value)}" ${state.filters.vessels.has(value) ? "selected" : ""}>${escapeHtml(value)}</option>`)
      .join("");
  }

  function updateVesselFilterSummary(values, visibleCount) {
    const selectedCount = state.filters.vessels.size;
    const total = values.length;
    $("#vesselFilterSummary").textContent = selectedCount ? `${selectedCount}/${total} selected` : `${visibleCount}/${total} shown`;
  }

  function renderEditorOptions() {
    const activeVessels = state.vessels.filter((item) => item.active !== false);
    fillDatalist("#vesselList", unique(activeVessels.map((item) => item.name).concat(state.deliveries.map((row) => row.delivery_vessel))));
    fillDatalist("#terminalList", unique(state.deliveries.map((row) => row.terminal).concat(state.vessels.map((item) => item.home_terminal))));
    fillDatalist("#atollList", unique(state.deliveries.map((row) => row.atoll)));
    fillDatalist("#operatingGroupList", unique(state.deliveries.map((row) => row.operating_group)));

    const zoneInput = $("#zoneInput");
    const current = zoneInput.value;
    zoneInput.innerHTML = Object.keys(seed.zones || zoneColors)
      .map((zone) => `<option value="${escapeHtml(zone)}">${escapeHtml(zoneLabel(zone))}</option>`)
      .join("");
    if (current) zoneInput.value = current;
  }

  function renderKpis(rows) {
    const totals = rows.reduce(
      (acc, row) => {
        acc.mgo += row.mgo_avg_month;
        acc.ulg += row.ulg_avg_month;
        acc.trips += row.trips_mgo + row.trips_ulg;
        acc.islands.add(row.id);
        acc.vessels.add(row.delivery_vessel);
        return acc;
      },
      { mgo: 0, ulg: 0, trips: 0, islands: new Set(), vessels: new Set() }
    );
    $("#kpiGrid").innerHTML = [
      kpi("MGO / month", litres(totals.mgo), `${rows.length} delivery rows`),
      kpi("ULG / month", litres(totals.ulg), `${totals.islands.size} islands`),
      kpi("Trips / month", fmt.format(totals.trips), "MGO and ULG trips"),
      kpi("Vessels", fmt.format(totals.vessels.size), rows.length ? "assigned in current view" : "no vessels in view"),
    ].join("");
  }

  function renderMap(rows) {
    const svg = $("#geoMap");
    const tooltip = $("#mapTooltip");
    const activeIds = new Set(rows.map((row) => row.id));
    const hasFilters = filtersAreActive();
    const rowsByAtoll = groupBy(state.deliveries, (row) => row.atoll_code || atollCodeFor(row.atoll));
    const activeByAtoll = groupBy(rows, (row) => row.atoll_code || atollCodeFor(row.atoll));
    const W = 640;
    const latMax = 7.45;
    const latMin = -1.0;
    const lonMin = 72.28;
    const lonMax = 74.02;
    const padL = 58;
    const padR = 42;
    const padT = 50;
    const padB = 46;
    const scale = (W - padL - padR) / (lonMax - lonMin);
    const H = Math.round(padT + (latMax - latMin) * scale + padB);
    const project = (lat, lon) => [padL + (lon - lonMin) * scale, padT + (latMax - lat) * scale];

    state.map.width = W;
    state.map.height = H;
    if (state.map.centerX === null || state.map.centerY === null) {
      state.map.centerX = W / 2;
      state.map.centerY = H / 2;
    }
    applyMapViewBox();
    svg.innerHTML = "";

    const grid = svgEl("g", {}, svg);
    for (let lat = 7; lat >= -1; lat -= 1) {
      const [, y] = project(lat, lonMin);
      svgEl("line", { x1: padL - 6, y1: y, x2: W - padR + 6, y2: y, class: "map-grid" }, grid);
    }
    for (let lon = 72.5; lon <= 74; lon += 0.5) {
      const [x] = project(latMax, lon);
      svgEl("line", { x1: x, y1: padT - 10, x2: x, y2: H - padB + 10, class: "map-grid" }, grid);
    }

    const hullGroup = svgEl("g", {}, svg);
    (seed.atoll_hulls || []).forEach((hull) => {
      const allRows = rowsByAtoll.get(hull.code) || [];
      const activeRows = activeByAtoll.get(hull.code) || [];
      const zone = dominant(allRows.map((row) => row.zone)) || "";
      const path = svgEl(
        "path",
        {
          d: hull.d,
          fill: zoneColors[zone] || "#9aa9ad",
          "fill-opacity": activeRows.length ? 0.22 : 0.08,
          class: `atoll-hull${hasFilters && !activeRows.length ? " muted" : ""}`,
        },
        hullGroup
      );
      path.addEventListener("mousemove", (event) => showMapTip(event, atollTip(hull, activeRows, allRows)));
      path.addEventListener("mouseleave", hideMapTip);
      path.addEventListener("click", () => {
        toggleSetValue(state.filters.atolls, atollNameFromCode(hull.code) || hull.name);
        renderAll();
      });
      if (activeRows.length || !hasFilters) {
        svgEl("text", { x: hull.cx, y: hull.cy, class: "map-label" }, hullGroup).textContent = hull.code;
      }
    });

    const contextGroup = svgEl("g", {}, svg);
    (seed.context_islands || []).forEach((item) => {
      const [x, y] = project(item.lat, item.lon);
      svgEl("circle", { cx: x, cy: y, r: 1.4, class: "context-dot" }, contextGroup);
    });

    const dotGroup = svgEl("g", {}, svg);
    const labelGroup = svgEl("g", {}, svg);
    state.deliveries.forEach((row) => {
      const [x, y] = project(row.lat, row.lon);
      const active = activeIds.has(row.id);
      const dot = svgEl(
        "circle",
        {
          cx: x,
          cy: y,
          r: radiusFor(row),
          fill: zoneColors[row.zone] || "#6f7b78",
          class: `island-dot${hasFilters && !active ? " muted" : ""}`,
          "data-id": row.id,
        },
        dotGroup
      );
      dot.addEventListener("mousemove", (event) => showMapTip(event, islandTip(row)));
      dot.addEventListener("mouseleave", hideMapTip);
      dot.addEventListener("click", () => selectDelivery(row.id));
      if (active && (state.map.zoom >= 1.4 || rows.length <= 35)) {
        const label = svgEl("text", { x: x + radiusFor(row) + 4, y: y - 3, class: "island-label" }, labelGroup);
        label.textContent = dhivehiIslandName(row);
      }
    });

    $("#mapCount").textContent = `${rows.length} rows`;
    $("#mapSubtitle").textContent = hasFilters ? "Filtered delivery footprint" : "All active deliveries";

    function showMapTip(event, html) {
      tooltip.innerHTML = html;
      tooltip.hidden = false;
      const bounds = $(".map-wrap").getBoundingClientRect();
      const x = Math.min(bounds.width - 272, Math.max(10, event.clientX - bounds.left + 12));
      const y = Math.min(bounds.height - 110, Math.max(10, event.clientY - bounds.top + 12));
      tooltip.style.left = `${x}px`;
      tooltip.style.top = `${y}px`;
    }

    function hideMapTip() {
      tooltip.hidden = true;
    }
  }

  function setMapZoom(nextZoom) {
    state.map.zoom = Math.max(1, Math.min(7, Number(nextZoom) || 1));
    renderMap(filteredDeliveries());
  }

  function resetMapView() {
    state.map.zoom = 1;
    state.map.centerX = state.map.width / 2;
    state.map.centerY = state.map.height / 2;
    renderMap(filteredDeliveries());
  }

  function endMapDrag(svg, event) {
    state.map.dragging = false;
    state.map.dragStart = null;
    svg.classList.remove("dragging");
    try {
      svg.releasePointerCapture(event.pointerId);
    } catch (_error) {
      // Pointer capture may already be released by the browser.
    }
  }

  function applyMapViewBox() {
    const svg = $("#geoMap");
    if (!svg || !state.map.width || !state.map.height) return;
    const zoom = Math.max(1, Math.min(7, state.map.zoom || 1));
    state.map.zoom = zoom;
    const viewW = state.map.width / zoom;
    const viewH = state.map.height / zoom;
    const minX = viewW / 2;
    const maxX = state.map.width - viewW / 2;
    const minY = viewH / 2;
    const maxY = state.map.height - viewH / 2;
    state.map.centerX = clamp(state.map.centerX ?? state.map.width / 2, minX, maxX);
    state.map.centerY = clamp(state.map.centerY ?? state.map.height / 2, minY, maxY);
    svg.setAttribute("viewBox", `${state.map.centerX - viewW / 2} ${state.map.centerY - viewH / 2} ${viewW} ${viewH}`);
  }

  function renderZoneChart(rows) {
    const groups = Object.keys(seed.zones || zoneColors).map((zone) => {
      const list = rows.filter((row) => row.zone === zone);
      return {
        zone,
        label: zoneLabel(zone),
        mgo: sum(list, "mgo_avg_month"),
        ulg: sum(list, "ulg_avg_month"),
        trips: list.reduce((total, row) => total + row.trips_mgo + row.trips_ulg, 0),
        islands: list.length,
      };
    });
    const maxMgo = Math.max(1, ...groups.map((item) => item.mgo));
    const maxUlg = Math.max(1, ...groups.map((item) => item.ulg));
    const width = 980;
    const rowH = 88;
    const height = 76 + groups.length * rowH + 28;
    const left = 172;
    const right = 190;
    const chartW = width - left - right;
    const barH = 22;
    const svg = [
      `<svg viewBox="0 0 ${width} ${height}" aria-label="Monthly requirement by zone">`,
      `<text x="20" y="30" class="chart-title">Monthly fuel requirement by zone</text>`,
      `<circle cx="${left}" cy="27" r="5" fill="${chartColors.mgo}"></circle>`,
      `<text x="${left + 12}" y="32" class="chart-legend">MGO</text>`,
      `<circle cx="${left + 92}" cy="27" r="5" fill="${chartColors.ulg}"></circle>`,
      `<text x="${left + 104}" y="32" class="chart-legend">ULG</text>`,
      `<text x="${width - right + 22}" y="32" class="chart-legend">Trips / islands</text>`,
    ];

    groups.forEach((item, index) => {
      const y = 66 + index * rowH;
      const mgoW = (item.mgo / maxMgo) * chartW;
      const ulgW = item.ulg ? (item.ulg / maxUlg) * chartW : 0;
      const zoneColor = zoneColors[item.zone] || "var(--grey)";
      svg.push(`<line x1="20" y1="${y + rowH - 12}" x2="${width - 24}" y2="${y + rowH - 12}" class="chart-separator"></line>`);
      svg.push(`<rect x="20" y="${y + 3}" width="42" height="42" rx="9" fill="${zoneColor}" opacity="0.95"></rect>`);
      svg.push(`<text x="41" y="${y + 30}" class="chart-zone-code">${escapeHtml(item.zone)}</text>`);
      svg.push(`<text x="76" y="${y + 21}" class="chart-zone-label">${escapeHtml(item.label.replace(/^. - /, ""))}</text>`);
      svg.push(`<text x="76" y="${y + 43}" class="chart-zone-sub">${litres(item.mgo + item.ulg)} total</text>`);
      svg.push(`<rect x="${left}" y="${y}" width="${chartW}" height="${barH}" rx="6" class="chart-rail"></rect>`);
      svg.push(`<rect x="${left}" y="${y}" width="${Math.max(2, mgoW)}" height="${barH}" rx="6" fill="${chartColors.mgo}"></rect>`);
      svg.push(`<rect x="${left}" y="${y + 34}" width="${chartW}" height="${barH}" rx="6" class="chart-rail"></rect>`);
      svg.push(`<rect x="${left}" y="${y + 34}" width="${Math.max(item.ulg ? 2 : 0, ulgW)}" height="${barH}" rx="6" fill="${chartColors.ulg}"></rect>`);
      svg.push(`<text x="${left - 12}" y="${y + 16}" class="chart-lane-label">MGO</text>`);
      svg.push(`<text x="${left - 12}" y="${y + 50}" class="chart-lane-label">ULG</text>`);
      svg.push(`<text x="${Math.min(left + mgoW + 10, width - right - 84)}" y="${y + 16}" class="chart-value">${litres(item.mgo)}</text>`);
      svg.push(`<text x="${Math.min(left + ulgW + 10, width - right - 84)}" y="${y + 50}" class="chart-value">${litres(item.ulg)}</text>`);
      svg.push(`<text x="${width - right + 22}" y="${y + 23}" class="chart-side-value">${fmt.format(item.trips)} trips</text>`);
      svg.push(`<text x="${width - right + 22}" y="${y + 47}" class="chart-zone-sub">${fmt.format(item.islands)} rows</text>`);
    });
    svg.push("</svg>");
    $("#zoneChart").innerHTML = svg.join("");
  }

  function renderPivotTable(rows) {
    const { columns, records } = buildPivot(state.pivot, rows);
    const html = records.length
      ? `<table><thead><tr>${columns.map((col) => `<th class="${col.num ? "num" : ""}">${escapeHtml(col.label)}</th>`).join("")}</tr></thead><tbody>${records
          .map(
            (record) =>
              `<tr>${columns
                .map((col) => `<td class="${col.num ? "num" : ""}">${formatCell(record[col.key], col)}</td>`)
                .join("")}</tr>`
          )
          .join("")}</tbody></table>`
      : `<div class="empty">No pivot rows match the current slicers.</div>`;
    $("#pivotTable").innerHTML = html;
  }

  function buildPivot(kind, rows) {
    if (kind === "group") {
      const records = aggregate(rows, (row) => row.operating_group || "Unassigned").map((item) => ({
        name: item.key,
        islands: item.count,
        zones: [...item.zones].sort().join(", "),
        vessels: [...item.vessels].size,
        mgo: item.mgo,
        ulg: item.ulg,
        trips: item.trips,
        capacity: item.capacity,
        load: item.capacity ? item.mgo / item.capacity : 0,
      }));
      return {
        columns: [
          { key: "name", label: "Operating group" },
          { key: "islands", label: "Rows", num: true },
          { key: "zones", label: "Zones" },
          { key: "vessels", label: "Vessels", num: true },
          { key: "mgo", label: "MGO", num: true, litres: true },
          { key: "ulg", label: "ULG", num: true, litres: true },
          { key: "trips", label: "Trips", num: true },
          { key: "load", label: "Load", num: true, percent: true },
        ],
        records: records.sort((a, b) => b.mgo - a.mgo),
      };
    }

    if (kind === "vessel") {
      const records = aggregate(rows, (row) => row.delivery_vessel).map((item) => {
        const vessel = vesselByName(item.key);
        return {
          name: item.key,
          capacityTrip: vessel.capacity_liters,
          mgo: item.mgo,
          ulg: item.ulg,
          trips: item.trips,
          capacity: item.capacity,
          load: item.capacity ? item.mgo / item.capacity : 0,
          terminals: [...item.terminals].join(", "),
        };
      });
      return {
        columns: [
          { key: "name", label: "Vessel" },
          { key: "capacityTrip", label: "Cap. / trip", num: true, litres: true },
          { key: "capacity", label: "Monthly cap.", num: true, litres: true },
          { key: "mgo", label: "MGO", num: true, litres: true },
          { key: "ulg", label: "ULG", num: true, litres: true },
          { key: "trips", label: "Trips", num: true },
          { key: "load", label: "Load", num: true, percent: true },
          { key: "terminals", label: "Terminals" },
        ],
        records: records.sort((a, b) => b.mgo - a.mgo),
      };
    }

    if (kind === "atoll") {
      const records = aggregate(rows, (row) => row.atoll).map((item) => ({
        name: item.key,
        zones: [...item.zones].sort().join(", "),
        islands: item.count,
        mgo: item.mgo,
        ulg: item.ulg,
        trips: item.trips,
        vessels: [...item.vessels].size,
        capacity: item.capacity,
      }));
      return {
        columns: [
          { key: "name", label: "Atoll" },
          { key: "zones", label: "Zones" },
          { key: "islands", label: "Islands", num: true },
          { key: "mgo", label: "MGO", num: true, litres: true },
          { key: "ulg", label: "ULG", num: true, litres: true },
          { key: "trips", label: "Trips", num: true },
          { key: "vessels", label: "Vessels", num: true },
          { key: "capacity", label: "Capacity", num: true, litres: true },
        ],
        records: records.sort((a, b) => b.mgo - a.mgo),
      };
    }

    if (kind === "terminal") {
      const records = aggregate(rows, (row) => row.terminal).map((item) => ({
        name: item.key,
        zones: [...item.zones].sort().join(", "),
        islands: item.count,
        mgo: item.mgo,
        ulg: item.ulg,
        trips: item.trips,
        vessels: [...item.vessels].size,
        load: item.capacity ? item.mgo / item.capacity : 0,
      }));
      return {
        columns: [
          { key: "name", label: "Terminal" },
          { key: "zones", label: "Zones" },
          { key: "islands", label: "Islands", num: true },
          { key: "mgo", label: "MGO", num: true, litres: true },
          { key: "ulg", label: "ULG", num: true, litres: true },
          { key: "trips", label: "Trips", num: true },
          { key: "vessels", label: "Vessels", num: true },
          { key: "load", label: "Load", num: true, percent: true },
        ],
        records: records.sort((a, b) => b.mgo - a.mgo),
      };
    }

    const records = aggregate(rows, (row) => row.zone).map((item) => ({
      name: zoneLabel(item.key),
      terminal: (seed.zones && seed.zones[item.key] && seed.zones[item.key].term) || [...item.terminals].join(", "),
      islands: item.count,
      mgo: item.mgo,
      ulg: item.ulg,
      trips: item.trips,
      vessels: [...item.vessels].size,
      capacity: item.capacity,
      load: item.capacity ? item.mgo / item.capacity : 0,
    }));
    return {
      columns: [
        { key: "name", label: "Zone" },
        { key: "terminal", label: "Terminal" },
        { key: "islands", label: "Islands", num: true },
        { key: "mgo", label: "MGO", num: true, litres: true },
        { key: "ulg", label: "ULG", num: true, litres: true },
        { key: "trips", label: "Trips", num: true },
        { key: "vessels", label: "Vessels", num: true },
        { key: "capacity", label: "Capacity", num: true, litres: true },
        { key: "load", label: "Load", num: true, percent: true },
      ],
      records: records.sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  function renderDetailTable(rows) {
    $("#detailCount").textContent = `${rows.length} rows`;
    if (!rows.length) {
      $("#detailTable").innerHTML = `<div class="empty">No island rows match the current slicers.</div>`;
      return;
    }
    const sorted = rows.slice().sort((a, b) => {
      return `${a.zone} ${a.atoll} ${a.island_name}`.localeCompare(`${b.zone} ${b.atoll} ${b.island_name}`);
    });
    $("#detailTable").innerHTML = `<table>
      <thead>
        <tr>
          <th>Island</th>
          <th>Type</th>
          <th class="num">Priority</th>
          <th>Zone</th>
          <th>Atoll</th>
          <th>Group</th>
          <th>Vessel</th>
          <th>Terminal</th>
          <th class="num">MGO</th>
          <th class="num">ULG</th>
          <th class="num">Trips</th>
          <th class="num">Capacity</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        ${sorted
          .map(
            (row) => `<tr>
              <td>${escapeHtml(row.island_name)}</td>
              <td>${typeBadge(row.customer_category)}</td>
              <td class="num">${fmt.format(row.onboard_priority || 0)}</td>
              <td>${zoneBadge(row.zone)}</td>
              <td>${escapeHtml(row.atoll)}</td>
              <td>${escapeHtml(row.operating_group || "-")}</td>
              <td>${escapeHtml(row.delivery_vessel)}</td>
              <td>${escapeHtml(row.terminal)}</td>
              <td class="num">${litres(row.mgo_avg_month)}</td>
              <td class="num">${litres(row.ulg_avg_month)}</td>
              <td class="num">${fmt.format(row.trips_mgo + row.trips_ulg)}</td>
              <td class="num">${litres(monthlyCapacityFor(row))}</td>
              <td><button class="row-action" data-edit="${escapeHtml(row.id)}">Edit</button></td>
            </tr>`
          )
          .join("")}
      </tbody>
    </table>`;
    $$("[data-edit]", $("#detailTable")).forEach((button) => {
      button.addEventListener("click", () => selectDelivery(button.dataset.edit));
    });
  }

  function renderVesselTable() {
    const usage = aggregate(state.deliveries, (row) => row.delivery_vessel);
    const byVessel = new Map(usage.map((item) => [item.key, item]));
    const visibleVessels = state.vessels.filter((vessel) => vessel.active !== false || byVessel.has(vessel.name));
    if (!visibleVessels.length) {
      $("#vesselTable").innerHTML = `<div class="empty">No vessels saved.</div>`;
      return;
    }
    $("#vesselTable").innerHTML = `<table>
      <thead>
        <tr>
          <th>Vessel</th>
          <th class="num">Cap.</th>
          <th class="num">Trips</th>
          <th class="num">Load</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        ${visibleVessels
          .slice()
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((vessel) => {
            const item = byVessel.get(vessel.name);
            const mgo = item ? item.mgo : 0;
            const capacity = item ? item.capacity : 0;
            return `<tr>
              <td>${escapeHtml(vessel.name)}${vessel.active ? "" : " <span class=\"type-badge\">Inactive</span>"}</td>
              <td class="num">${litres(vessel.capacity_liters)}</td>
              <td class="num">${item ? fmt.format(item.trips) : "0"}</td>
              <td class="num">${capacity ? percent(mgo / capacity) : "0%"}</td>
              <td><button class="row-action" data-vessel="${escapeHtml(vessel.name)}">Edit</button></td>
            </tr>`;
          })
          .join("")}
      </tbody>
    </table>`;
    $$("[data-vessel]", $("#vesselTable")).forEach((button) => {
      button.addEventListener("click", () => {
        const vessel = vesselByName(button.dataset.vessel);
        fillVesselForm(vessel);
      });
    });
  }

  function selectDelivery(id) {
    const row = state.deliveries.find((item) => item.id === id);
    if (!row) return;
    state.selectedDeliveryId = id;
    fillDeliveryForm(row);
    $(".editor").scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  function fillDeliveryForm(row) {
    $("#deliveryId").value = row.id || "";
    $("#islandName").value = row.island_name || "";
    $("#atollName").value = row.atoll || "";
    $("#zoneInput").value = row.zone || "A";
    $("#categoryInput").value = row.customer_category || "Resort";
    $("#operatingStatusInput").value = row.operating_status || (row.customer_category === "Project" ? "Project" : "Operating");
    $("#priorityInput").value = row.onboard_priority ?? 0;
    $("#terminalInput").value = row.terminal || "";
    $("#customerInput").value = row.customer_name || "";
    $("#ownerInput").value = row.owner || "";
    $("#operatingGroupInput").value = row.operating_group || "";
    $("#supplierInput").value = row.supplier || "";
    $("#sapCodeInput").value = row.sap_code || "";
    $("#sapInput").value = row.sap_customer_name || "";
    $("#vesselInput").value = row.delivery_vessel || "";
    $("#qtyTripInput").value = row.mgo_qty_trip || 0;
    $("#mgoInput").value = row.mgo_avg_month || 0;
    $("#ulgInput").value = row.ulg_avg_month || 0;
    $("#mgoTripsInput").value = row.trips_mgo || 0;
    $("#ulgTripsInput").value = row.trips_ulg || 0;
    $("#latInput").value = row.lat || "";
    $("#lonInput").value = row.lon || "";
    $("#notesInput").value = row.notes || "";
    $("#deleteDeliveryBtn").disabled = !row.id;
  }

  async function saveDelivery(event) {
    event.preventDefault();
    const id = $("#deliveryId").value || newId("del", $("#atollName").value, $("#islandName").value);
    const row = normalizeDelivery({
      id,
      atoll: $("#atollName").value.trim(),
      atoll_code: atollCodeFor($("#atollName").value.trim()),
      island_name: $("#islandName").value.trim(),
      island_with_atoll: `${$("#atollName").value.trim()} ${$("#islandName").value.trim()}`.trim(),
      customer_name: $("#customerInput").value.trim(),
      resort_name: $("#customerInput").value.trim(),
      sap_customer_name: $("#sapInput").value.trim(),
      sap_code: $("#sapCodeInput").value.trim(),
      customer_category: $("#categoryInput").value,
      operating_status: $("#operatingStatusInput").value,
      owner: $("#ownerInput").value.trim(),
      operating_group: $("#operatingGroupInput").value.trim(),
      supplier: $("#supplierInput").value.trim(),
      onboard_priority: numberValue("#priorityInput"),
      mgo_avg_month: numberValue("#mgoInput"),
      ulg_avg_month: numberValue("#ulgInput"),
      mgo_qty_trip: numberValue("#qtyTripInput"),
      trips_mgo: numberValue("#mgoTripsInput"),
      trips_ulg: numberValue("#ulgTripsInput"),
      delivery_vessel: $("#vesselInput").value.trim(),
      terminal: $("#terminalInput").value.trim(),
      zone: $("#zoneInput").value,
      lat: numberValue("#latInput"),
      lon: numberValue("#lonInput"),
      notes: $("#notesInput").value.trim(),
    });

    if (!row.delivery_vessel || !row.island_name || !row.atoll) {
      toast("Island, atoll, and vessel are required.");
      return;
    }

    const existing = state.deliveries.findIndex((item) => item.id === row.id);
    if (existing >= 0) state.deliveries[existing] = row;
    else state.deliveries.push(row);
    const ensuredVessel = ensureVessel(row.delivery_vessel, row.mgo_qty_trip, row.terminal);

    try {
      if (api.enabled && ensuredVessel) {
        await api.upsert("vessels", [serializeVesselForStorage(ensuredVessel)], "name");
      }
      await persistRows("deliveries", [row], "id");
      state.selectedDeliveryId = row.id;
      renderAll();
      toast("Delivery saved.");
    } catch (error) {
      toast(`Save failed: ${friendlyError(error)}`);
    }
  }

  async function deleteSelectedDelivery() {
    const id = $("#deliveryId").value;
    if (!id) return;
    if (!window.confirm("Delete this delivery row?")) return;
    const previous = state.deliveries.slice();
    state.deliveries = state.deliveries.filter((row) => row.id !== id);
    state.selectedDeliveryId = "";
    try {
      if (api.enabled) await api.remove("deliveries", "id", id);
      else writeLocal();
      renderAll();
      toast("Delivery deleted.");
    } catch (error) {
      state.deliveries = previous;
      toast(`Delete failed: ${friendlyError(error)}`);
    }
  }

  function fillVesselForm(vessel) {
    $("#vesselNameInput").value = vessel.name || "";
    $("#vesselCapacityInput").value = vessel.capacity_liters || 0;
    $("#vesselTerminalInput").value = vessel.home_terminal || "";
    $("#vesselActiveInput").checked = vessel.active !== false;
  }

  async function saveVessel(event) {
    event.preventDefault();
    const vessel = normalizeVessel({
      name: $("#vesselNameInput").value.trim(),
      capacity_liters: numberValue("#vesselCapacityInput"),
      home_terminal: $("#vesselTerminalInput").value.trim(),
      active: $("#vesselActiveInput").checked,
      notes: "",
    });
    if (!vessel.name) {
      toast("Vessel name is required.");
      return;
    }
    const existing = state.vessels.findIndex((item) => item.name === vessel.name);
    if (existing >= 0) state.vessels[existing] = vessel;
    else state.vessels.push(vessel);
    try {
      await persistRows("vessels", [vessel], "name");
      renderAll();
      fillVesselForm(vessel);
      toast("Vessel saved.");
    } catch (error) {
      toast(`Vessel save failed: ${friendlyError(error)}`);
    }
  }

  async function seedRemoteDatabase() {
    if (!api.enabled) {
      toast("Add Supabase URL and anon key before seeding the database.");
      return;
    }
    if (!window.confirm("Upload the project seed data to Supabase? Existing matching rows will be updated.")) return;
    try {
      setStatus("Seeding", "local");
      await api.upsert("vessels", seed.vessels.map(normalizeVessel).map(serializeVesselForStorage), "name");
      const rows = seed.deliveries.map(normalizeDelivery);
      for (let index = 0; index < rows.length; index += 40) {
        await api.upsert("deliveries", rows.slice(index, index + 40).map(serializeDeliveryForStorage), "id");
      }
      toast("Supabase seed completed.");
      await refreshData();
    } catch (error) {
      setStatus("Seed failed", "error");
      toast(`Seed failed: ${friendlyError(error)}`);
    }
  }

  async function persistRows(table, rows, conflictKey) {
    if (api.enabled) {
      const payload = table === "deliveries" ? rows.map(serializeDeliveryForStorage) : rows.map(serializeVesselForStorage);
      await api.upsert(table, payload, conflictKey);
      state.source = "supabase";
      setStatus("Supabase connected", "connected");
      return;
    }
    state.source = "local";
    const saved = writeLocal();
    setStatus(saved ? "Local edits" : "Local session", "local");
  }

  function filteredDeliveries() {
    const f = state.filters;
    return state.deliveries.filter((row) => {
      if (f.zones.size && !f.zones.has(row.zone)) return false;
      if (f.vessels.size && !f.vessels.has(row.delivery_vessel)) return false;
      if (f.operatingGroups.size && !f.operatingGroups.has(row.operating_group)) return false;
      if (f.atolls.size && !f.atolls.has(row.atoll)) return false;
      if (f.terminals.size && !f.terminals.has(row.terminal)) return false;
      if (f.categories.size && !f.categories.has(row.customer_category)) return false;
      if (f.search) {
        const haystack = [
          row.island_name,
          row.atoll,
          row.customer_name,
          row.sap_customer_name,
          row.sap_code,
          row.operating_status,
          row.owner,
          row.operating_group,
          row.supplier,
          row.delivery_vessel,
          row.terminal,
          row.zone,
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(f.search)) return false;
      }
      return true;
    });
  }

  function clearFilters() {
    Object.values(state.filters).forEach((value) => {
      if (value instanceof Set) value.clear();
    });
    state.filters.search = "";
    $("#searchFilter").value = "";
    $("#vesselFilterSearch").value = "";
    $$('input[name="categoryFilter"]').forEach((item) => {
      item.checked = false;
    });
    renderAll();
  }

  function filtersAreActive() {
    const f = state.filters;
    return Boolean(
        f.search ||
        f.zones.size ||
        f.vessels.size ||
        f.operatingGroups.size ||
        f.atolls.size ||
        f.terminals.size ||
        f.categories.size
    );
  }

  function aggregate(rows, keyFn) {
    const map = new Map();
    rows.forEach((row) => {
      const key = keyFn(row) || "Unassigned";
      const item =
        map.get(key) ||
        {
          key,
          count: 0,
          mgo: 0,
          ulg: 0,
          trips: 0,
          capacity: 0,
          zones: new Set(),
          vessels: new Set(),
          terminals: new Set(),
        };
      item.count += 1;
      item.mgo += row.mgo_avg_month;
      item.ulg += row.ulg_avg_month;
      item.trips += row.trips_mgo + row.trips_ulg;
      item.capacity += monthlyCapacityFor(row);
      item.zones.add(row.zone);
      item.vessels.add(row.delivery_vessel);
      item.terminals.add(row.terminal);
      map.set(key, item);
    });
    return [...map.values()];
  }

  function monthlyCapacityFor(row) {
    const vessel = vesselByName(row.delivery_vessel);
    const tripCapacity = vessel && vessel.capacity_liters ? vessel.capacity_liters : row.mgo_qty_trip;
    return Number(tripCapacity || 0) * Number(row.trips_mgo || 0);
  }

  function vesselByName(name) {
    return state.vessels.find((item) => item.name === name) || blankVessel(name);
  }

  function ensureVessel(name, capacity, terminal) {
    if (!name) return null;
    const existing = state.vessels.find((item) => item.name === name);
    if (existing) {
      existing.capacity_liters = Math.max(existing.capacity_liters || 0, Number(capacity || 0));
      if (!existing.home_terminal) existing.home_terminal = terminal || "";
      return existing;
    }
    const vessel = normalizeVessel({ name, capacity_liters: capacity || 0, home_terminal: terminal || "", active: true });
    state.vessels.push(vessel);
    return vessel;
  }

  function makeSupabaseClient(config) {
    const url = (config.SUPABASE_URL || config.supabaseUrl || "").replace(/\/$/, "");
    const key =
      config.SUPABASE_PUBLISHABLE_KEY ||
      config.SUPABASE_ANON_KEY ||
      config.supabasePublishableKey ||
      config.supabaseAnonKey ||
      "";
    const enabled = Boolean(url && key);
    const headers = {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    };

    async function request(path, options = {}) {
      const response = await fetch(`${url}/rest/v1/${path}`, {
        ...options,
        headers: {
          ...headers,
          Prefer: options.prefer || options.headers?.Prefer || "return=representation",
          ...(options.headers || {}),
        },
      });
      if (!response.ok) {
        const text = await response.text();
        throw new Error(text || response.statusText);
      }
      if (response.status === 204) return null;
      const text = await response.text();
      return text ? JSON.parse(text) : null;
    }

    return {
      enabled,
      select(table, query) {
        if (!enabled) return Promise.resolve([]);
        return request(`${table}?${query}`, { method: "GET", headers: { Prefer: "" } });
      },
      upsert(table, rows, conflictKey) {
        if (!enabled) return Promise.resolve(rows);
        return request(`${table}?on_conflict=${encodeURIComponent(conflictKey)}`, {
          method: "POST",
          body: JSON.stringify(rows),
          prefer: "resolution=merge-duplicates,return=representation",
        });
      },
      remove(table, keyName, value) {
        if (!enabled) return Promise.resolve(null);
        return request(`${table}?${encodeURIComponent(keyName)}=eq.${encodeURIComponent(value)}`, {
          method: "DELETE",
          prefer: "return=minimal",
        });
      },
    };
  }

  function normalizeDelivery(row) {
    const parsedNotes = extractNoteMeta(row.notes || "");
    const atoll = row.atoll || "";
    const island = row.island_name || row.name || "";
    const operatingStatus = row.operating_status || parsedNotes.meta.operating_status || (row.customer_category === "Project" ? "Project" : "Operating");
    const operatingGroup =
      row.operating_group ||
      row.operating_group_name ||
      row.group ||
      parsedNotes.meta.operating_group ||
      parsedNotes.meta.operating_group_name ||
      "";
    const onboardPriority = Number(row.onboard_priority ?? parsedNotes.meta.onboard_priority ?? 0);
    return {
      id: row.id || newId("del", atoll, island),
      atoll,
      atoll_code: row.atoll_code || atollCodeFor(atoll),
      island_name: island,
      dhivehi_name: row.dhivehi_name || parsedNotes.meta.dhivehi_name || "",
      island_with_atoll: row.island_with_atoll || `${atoll} ${island}`.trim(),
      customer_name: row.customer_name || row.cust || "",
      resort_name: row.resort_name || parsedNotes.meta.resort_name || row.customer_name || row.cust || "",
      sap_customer_name: row.sap_customer_name || row.sap || "",
      sap_code: String(row.sap_code ?? parsedNotes.meta.sap_code ?? "").trim(),
      customer_category: row.customer_category || (operatingStatus === "Project" ? "Project" : "Resort"),
      operating_status: operatingStatus,
      owner: row.owner || parsedNotes.meta.owner || "",
      operating_group: operatingGroup,
      supplier: row.supplier || parsedNotes.meta.supplier || "",
      onboard_priority: Number.isFinite(onboardPriority) ? onboardPriority : 0,
      mgo_avg_month: Number(row.mgo_avg_month || row.mgo || 0),
      ulg_avg_month: Number(row.ulg_avg_month || row.ulg || 0),
      mgo_qty_trip: Number(row.mgo_qty_trip || row.qty || 0),
      trips_mgo: Number(row.trips_mgo || row.tm || 0),
      trips_ulg: Number(row.trips_ulg || 0),
      delivery_vessel: row.delivery_vessel || row.v || "",
      terminal: row.terminal || row.t || "",
      zone: row.zone || row.z || "",
      lat: Number(row.lat || 0),
      lon: Number(row.lon || 0),
      notes: parsedNotes.notes,
    };
  }

  function serializeDeliveryForStorage(row) {
    const normalized = normalizeDelivery(row);
    return {
      id: normalized.id,
      atoll: normalized.atoll,
      atoll_code: normalized.atoll_code,
      island_name: normalized.island_name,
      island_with_atoll: normalized.island_with_atoll,
      customer_name: normalized.customer_name,
      sap_customer_name: normalized.sap_customer_name,
      customer_category: normalized.customer_category,
      mgo_avg_month: normalized.mgo_avg_month,
      ulg_avg_month: normalized.ulg_avg_month,
      mgo_qty_trip: normalized.mgo_qty_trip,
      trips_mgo: normalized.trips_mgo,
      trips_ulg: normalized.trips_ulg,
      delivery_vessel: normalized.delivery_vessel,
      terminal: normalized.terminal,
      zone: normalized.zone,
      lat: normalized.lat,
      lon: normalized.lon,
      notes: composeStorageNotes(normalized),
      updated_at: new Date().toISOString(),
    };
  }

  function serializeVesselForStorage(row) {
    const normalized = normalizeVessel(row);
    return {
      name: normalized.name,
      capacity_liters: normalized.capacity_liters,
      home_terminal: normalized.home_terminal,
      active: normalized.active,
      notes: normalized.notes,
      updated_at: new Date().toISOString(),
    };
  }

  function extractNoteMeta(notes) {
    const raw = String(notes || "");
    const jsonMatch = raw.match(/\[plan-meta\]([\s\S]*?)\[\/plan-meta\]/);
    if (jsonMatch) {
      try {
        const meta = JSON.parse(jsonMatch[1].trim());
        return { meta, notes: raw.replace(jsonMatch[0], "").trim() };
      } catch (_error) {
        return { meta: {}, notes: raw };
      }
    }

    const meta = {};
    const leftovers = [];
    raw
      .split(/\s+\|\s+/)
      .map((part) => part.trim())
      .filter(Boolean)
      .forEach((part) => {
        const parsed = part.match(/^([^:]+):\s*(.*)$/);
        if (!parsed) {
          leftovers.push(part);
          return;
        }
        const key = Object.entries(noteMetaLabels).find(([, label]) => label.toLowerCase() === parsed[1].trim().toLowerCase())?.[0];
        if (key) meta[key] = parsed[2].trim();
        else leftovers.push(part);
      });
    return { meta, notes: leftovers.join(" | ") };
  }

  function composeStorageNotes(row) {
    const meta = {
      resort_name: row.resort_name || row.customer_name || "",
      operating_status: row.operating_status || "",
      owner: row.owner || "",
      operating_group: row.operating_group || "",
      supplier: row.supplier || "",
      sap_code: row.sap_code || "",
      onboard_priority: Number(row.onboard_priority || 0),
      dhivehi_name: row.dhivehi_name || "",
    };
    const payload = `[plan-meta] ${JSON.stringify(meta)} [/plan-meta]`;
    return [payload, row.notes || ""].filter(Boolean).join("\n");
  }

  function normalizeVessel(row) {
    return {
      name: row.name || "",
      capacity_liters: Number(row.capacity_liters || 0),
      home_terminal: row.home_terminal || "",
      active: row.active !== false,
      notes: row.notes || "",
    };
  }

  function blankDelivery() {
    const first = filteredDeliveries()[0] || state.deliveries[0] || {};
    return normalizeDelivery({
      id: "",
      atoll: first.atoll || "",
      island_name: "",
      customer_category: "Resort",
      operating_status: "Operating",
      onboard_priority: 0,
      owner: "",
      operating_group: first.operating_group || "",
      supplier: "",
      sap_code: "",
      zone: first.zone || "A",
      terminal: first.terminal || "",
      delivery_vessel: first.delivery_vessel || "",
      mgo_qty_trip: first.mgo_qty_trip || 0,
      trips_mgo: 1,
      trips_ulg: 0,
      lat: first.lat || 4.175,
      lon: first.lon || 73.509,
    });
  }

  function blankVessel(name = "") {
    return normalizeVessel({ name, capacity_liters: 0, home_terminal: "", active: true, notes: "" });
  }

  function readLocal() {
    try {
      const store = browserStorage();
      if (!store) return null;
      const value = store.getItem(storageKey);
      return value ? JSON.parse(value) : null;
    } catch (_error) {
      return null;
    }
  }

  function writeLocal() {
    try {
      const store = browserStorage();
      if (!store) return false;
      store.setItem(
        storageKey,
        JSON.stringify({ deliveries: state.deliveries, vessels: state.vessels, saved_at: new Date().toISOString() })
      );
      return true;
    } catch (_error) {
      return false;
    }
  }

  function browserStorage() {
    try {
      return window.localStorage || null;
    } catch (_error) {
      return null;
    }
  }

  function setStatus(text, kind) {
    const status = $("#connectionStatus");
    status.textContent = text;
    status.classList.toggle("connected", kind === "connected");
    status.classList.toggle("error", kind === "error");
  }

  function toast(message) {
    const el = $("#toast");
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => el.classList.remove("show"), 3800);
  }

  function kpi(label, value, foot) {
    return `<article class="kpi"><b>${escapeHtml(label)}</b><strong>${escapeHtml(value)}</strong><small>${escapeHtml(foot)}</small></article>`;
  }

  function fillMultiSelect(selector, values, selected, labelFn = (value) => value) {
    const el = $(selector);
    el.innerHTML = values
      .filter(Boolean)
      .sort((a, b) => String(labelFn(a)).localeCompare(String(labelFn(b))))
      .map((value) => `<option value="${escapeHtml(value)}" ${selected.has(value) ? "selected" : ""}>${escapeHtml(labelFn(value))}</option>`)
      .join("");
  }

  function fillDatalist(selector, values) {
    $(selector).innerHTML = values
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b))
      .map((value) => `<option value="${escapeHtml(value)}"></option>`)
      .join("");
  }

  function formatCell(value, col) {
    if (col.percent) return percent(value);
    if (col.litres) return litres(value);
    if (typeof value === "number") return fmt.format(Math.round(value));
    return escapeHtml(value || "");
  }

  function typeBadge(type) {
    const css = type === "Resort" ? "resort" : type === "STELCO" ? "stelco" : type === "Project" ? "project" : "";
    return `<span class="type-badge ${css}">${escapeHtml(type || "Other")}</span>`;
  }

  function zoneBadge(zone) {
    return `<span class="zone-badge" style="background:${zoneColors[zone] || "#6f7b78"}">${escapeHtml(zone || "-")}</span>`;
  }

  function dhivehiIslandName(row) {
    return row.dhivehi_name || latinToThaana(row.island_name || row.customer_name || "");
  }

  function latinToThaana(value) {
    const text = String(value || "").replace(/\([^)]*\)/g, "").trim();
    if (!text) return "";
    const consonants = [
      ["sh", "ށ"],
      ["lh", "ޅ"],
      ["dh", "ދ"],
      ["th", "ތ"],
      ["ny", "ޏ"],
      ["gn", "ޏ"],
      ["ch", "ޗ"],
      ["kh", "ޚ"],
      ["gh", "ޣ"],
      ["ph", "ފ"],
      ["aa", "އާ"],
      ["ee", "އީ"],
      ["ii", "އީ"],
      ["oo", "އޫ"],
      ["oa", "އޯ"],
      ["ey", "އޭ"],
      ["a", "އަ"],
      ["i", "އި"],
      ["u", "އު"],
      ["e", "އެ"],
      ["o", "އޮ"],
      ["h", "ހ"],
      ["n", "ނ"],
      ["r", "ރ"],
      ["b", "ބ"],
      ["k", "ކ"],
      ["v", "ވ"],
      ["w", "ވ"],
      ["m", "މ"],
      ["f", "ފ"],
      ["d", "ޑ"],
      ["t", "ޓ"],
      ["l", "ލ"],
      ["g", "ގ"],
      ["s", "ސ"],
      ["y", "ޔ"],
      ["p", "ޕ"],
      ["j", "ޖ"],
      ["z", "ޒ"],
      ["q", "ޤ"],
      ["c", "ކ"],
      ["x", "ކްސ"],
    ];
    const vowels = [
      ["aa", "ާ"],
      ["ee", "ީ"],
      ["ii", "ީ"],
      ["oo", "ޫ"],
      ["oa", "ޯ"],
      ["ey", "ޭ"],
      ["ai", "ައި"],
      ["au", "ައު"],
      ["a", "ަ"],
      ["i", "ި"],
      ["u", "ު"],
      ["e", "ެ"],
      ["o", "ޮ"],
    ];
    return text
      .split(/(\s+|[-/]+)/)
      .map((part) => {
        if (!part.trim() || /^[-/\s]+$/.test(part)) return part;
        return latinWordToThaana(part, consonants, vowels);
      })
      .join("")
      .replace(/\s+/g, " ")
      .trim();
  }

  function latinWordToThaana(word, consonants, vowels) {
    const source = word.toLowerCase().replace(/[^a-z]/g, "");
    if (!source) return word;
    let index = 0;
    let out = "";
    while (index < source.length) {
      const initialVowel = vowels.find(([latin]) => source.startsWith(latin, index));
      if (initialVowel) {
        out += `އ${initialVowel[1]}`;
        index += initialVowel[0].length;
        continue;
      }

      const consonant = consonants.find(([latin]) => source.startsWith(latin, index));
      if (!consonant) {
        index += 1;
        continue;
      }
      index += consonant[0].length;
      const vowel = vowels.find(([latin]) => source.startsWith(latin, index));
      if (vowel) {
        out += consonant[1] + vowel[1];
        index += vowel[0].length;
      } else {
        out += consonant[1];
        if (index < source.length) out += "ް";
      }
    }
    return out;
  }

  function islandTip(row) {
    return `<b class="thaana">${escapeHtml(dhivehiIslandName(row))}</b>
      ${escapeHtml(row.island_name)} - ${escapeHtml(row.atoll)} atoll<br>
      ${escapeHtml(row.customer_category)} - ${escapeHtml(row.delivery_vessel)}<br>
      MGO ${litres(row.mgo_avg_month)} - ULG ${litres(row.ulg_avg_month)}<br>
      ${fmt.format(row.trips_mgo + row.trips_ulg)} trips / month`;
  }

  function atollTip(hull, activeRows, allRows) {
    const list = activeRows.length ? activeRows : allRows;
    return `<b>${escapeHtml(hull.name)} (${escapeHtml(hull.code)})</b>
      ${fmt.format(list.length)} delivery rows<br>
      MGO ${litres(sum(list, "mgo_avg_month"))}<br>
      ULG ${litres(sum(list, "ulg_avg_month"))}`;
  }

  function svgEl(tag, attrs, parent) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    Object.entries(attrs || {}).forEach(([key, value]) => el.setAttribute(key, value));
    if (parent) parent.appendChild(el);
    return el;
  }

  function sum(rows, key) {
    return rows.reduce((total, row) => total + Number(row[key] || 0), 0);
  }

  function unique(values) {
    return [...new Set(values.filter(Boolean))];
  }

  function groupBy(rows, fn) {
    const map = new Map();
    rows.forEach((row) => {
      const key = fn(row);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(row);
    });
    return map;
  }

  function dominant(values) {
    const counts = new Map();
    values.filter(Boolean).forEach((value) => counts.set(value, (counts.get(value) || 0) + 1));
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "";
  }

  function radiusFor(row) {
    return Math.max(2.8, Math.min(8.5, 2.8 + Math.sqrt(row.mgo_avg_month || 0) / 470));
  }

  function zoneLabel(zone) {
    const item = seed.zones && seed.zones[zone];
    return item ? `${zone} - ${item.sub}` : zone;
  }

  function atollCodeFor(atoll) {
    return (seed.atoll_code && seed.atoll_code[atoll]) || atoll || "";
  }

  function atollNameFromCode(code) {
    const entries = Object.entries(seed.atoll_code || {});
    return entries.find(([, value]) => value === code)?.[0] || "";
  }

  function toggleSetValue(set, value) {
    if (!value) return;
    if (set.has(value)) set.delete(value);
    else set.add(value);
  }

  function numberValue(selector) {
    return Number($(selector).value || 0);
  }

  function clamp(value, min, max) {
    if (min > max) return min;
    return Math.max(min, Math.min(max, value));
  }

  function newId(prefix, atoll, island) {
    const stamp = Date.now().toString(36);
    return `${prefix}-${slug(atoll)}-${slug(island)}-${stamp}`;
  }

  function slug(value) {
    return String(value || "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 42) || "item";
  }

  function litres(value) {
    const n = Number(value || 0);
    if (Math.abs(n) >= 1000000) return `${oneDecimal.format(n / 1000000)}M L`;
    if (Math.abs(n) >= 1000) return `${fmt.format(Math.round(n / 1000))}K L`;
    return `${fmt.format(Math.round(n))} L`;
  }

  function percent(value) {
    return `${oneDecimal.format(Number(value || 0) * 100)}%`;
  }

  function capacityBand(load) {
    if (!load) return "No capacity recorded";
    if (load > 1) return "Over assigned capacity";
    if (load > 0.85) return "Tight utilization";
    return "Available headroom";
  }

  function friendlyError(error) {
    const text = String(error && error.message ? error.message : error);
    try {
      const parsed = JSON.parse(text);
      if (parsed.code === "PGRST205") return "Database tables are not ready. Run supabase/schema.sql in Supabase SQL Editor first.";
      return parsed.message || parsed.hint || text;
    } catch (_error) {
      return text.length > 180 ? `${text.slice(0, 180)}...` : text;
    }
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function $(selector, root = document) {
    return root.querySelector(selector);
  }

  function $$(selector, root = document) {
    return [...root.querySelectorAll(selector)];
  }
})();
