(() => {
  "use strict";

  const config = window.TASK_COMMAND_SUPABASE || {};
  const accountButton = document.getElementById("accountButton");
  const accountCopy = document.getElementById("accountCopy");
  const authDialog = document.getElementById("authDialog");
  const authForm = document.getElementById("authForm");
  const authStatus = document.getElementById("authStatus");
  const loginGate = document.getElementById("loginGate");
  const loginForm = document.getElementById("loginForm");
  const loginStatus = document.getElementById("loginStatus");
  const syncBanner = document.getElementById("syncBanner");
  const syncState = document.getElementById("syncState");
  const originalSave = save;
  const api = {
    configured: false,
    connected: false,
    role: "local",
    userId: "",
    deleteTask: async () => {},
    saveReview: async () => {},
    // Mel Review requests (not tied to a weekday)
    displayName: "",
    requests: [],
    requestUpdates: new Map(),
    requestsLoaded: false,
    addRequest: async () => {},
    editRequest: async () => {},
    postRequestUpdate: async () => {},
    deleteRequest: async () => {},
    // Projects (Monday-style boards) and the people tasks can be assigned to
    staffId: "",
    projects: [],
    people: [],
    assignRequest: async () => {},
    moveRequest: async () => {},
    addProject: async () => {},
    editProject: async () => {},
    deleteProject: async () => {},
    // Mel Review: Clubworx decisions (tc_requests rows with kind = 'decision')
    decisionsReady: false,
    addDecision: async () => {},
    editDecision: async () => {},
    updateDecision: async () => {},
  };
  window.TaskCommandCloud = api;

  let client = null;
  let currentUser = null;
  let membership = null;
  let taskIds = new Map();
  let occurrenceIds = new Map();
  let syncTimer = null;
  let reloadTimer = null;
  let syncing = false;
  let applyingRemote = false;
  let lastPayload = "";
  let realtimeChannel = null;

  function setStatus(message, mode = "local") {
    syncState.textContent = message;
    syncBanner.dataset.mode = mode;
  }

  function setLocalUi(message = "Not connected") {
    accountCopy.innerHTML =
      "<strong>Local preview</strong>Browser-only storage";
    accountButton.textContent = "Connect";
    setStatus(message, "local");
  }

  function setLoginGate(visible, message = "") {
    loginGate.hidden = !visible;
    document.body.classList.toggle("auth-locked", visible);
    loginStatus.textContent = message;
  }

  function setSignedInUi() {
    const name =
      membership?.display_name || currentUser?.email || "Team member";
    accountCopy.innerHTML = `<strong>${esc(name)}</strong>${esc(membership.role === "owner" ? "Owner" : "Reviewer")}`;
    accountButton.textContent = "Sign out";
    setLoginGate(false);
    setStatus("Cloud connected", "connected");
    const syncNote = document.getElementById("syncNote");
    if (syncNote)
      syncNote.innerHTML =
        "<strong>Cloud workspace:</strong> changes sync to the shared Task Command workspace.";
    document.getElementById("storageNote").textContent =
      "Saved locally and synced to the shared Task Command workspace.";
  }

  function configured() {
    return Boolean(
      config.url &&
      config.publishableKey &&
      config.workspaceId &&
      window.supabase?.createClient,
    );
  }

  if (!configured()) {
    setLoginGate(false);
    setLocalUi("Supabase setup pending");
    authStatus.textContent =
      "The local Supabase configuration is not connected yet. You can continue testing in local preview mode.";
    accountButton.onclick = () => authDialog.showModal();
    return;
  }

  api.configured = true;
  setLoginGate(true);
  client = window.supabase.createClient(config.url, config.publishableKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });

  function canWriteTask(task) {
    return (
      membership?.role === "owner" ||
      !task.createdBy ||
      task.createdBy === api.userId
    );
  }

  function taskRow(task) {
    const system = Boolean(DATA.tasks[task.id]);
    return {
      workspace_id: config.workspaceId,
      client_key: task.id,
      name: task.name,
      note: task.note || "",
      category: task.cat || "adhoc",
      link: safeUrl(task.link || link(task.id) || "") || null,
      start_date: system ? "2020-01-01" : task.date,
      start_time: validTime(hhmm(task.time)) ? hhmm(task.time) : "09:00",
      duration_minutes: task.duration,
      priority: task.priority === "high" ? "high" : "normal",
      recurrence: system ? "custom" : task.recurrence || "none",
      recurrence_days: system ? task.days : task.days || [],
      non_negotiable: Boolean(task.nonNegotiable),
      is_system: system,
      created_by: task.createdBy || api.userId,
      updated_at: new Date().toISOString(),
    };
  }

  // Postgres returns time columns as "09:00:00"; the app works in "09:00".
  function hhmm(value) {
    return typeof value === "string" ? value.slice(0, 5) : "";
  }

  function occurrenceRow(record) {
    const taskId = taskIds.get(record.id);
    if (!taskId) return null;
    return {
      task_id: taskId,
      occurrence_date: record.date,
      status: statuses.includes(record.status) ? record.status : "todo",
      planned_time: validTime(hhmm(record.time)) ? hhmm(record.time) : null,
      duration_minutes: Math.max(
        5,
        Math.min(480, Number(record.duration) || 20),
      ),
      priority: record.priority === "high" ? "high" : "normal",
      note: String(record.note || "").slice(0, 3000),
      gates: Array.isArray(record.gates) ? record.gates.map(Boolean) : [],
      updated_by: api.userId,
      updated_at: new Date().toISOString(),
    };
  }

  function sharedPayload() {
    return JSON.stringify({
      personal: db.personal,
      records: db.records,
      settings: db.settings,
      links: db.links,
    });
  }

  function queueSync() {
    if (!api.connected || applyingRemote) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncToCloud, 700);
  }

  save = function saveWithCloudSync() {
    originalSave();
    queueSync();
  };

  async function upsertTasks() {
    const rows = [];
    if (membership.role === "owner") {
      for (const task of Object.values(DATA.tasks)) rows.push(taskRow(task));
    }
    for (const task of db.personal) {
      if (!task.createdBy) task.createdBy = api.userId;
      if (canWriteTask(task)) rows.push(taskRow(task));
    }
    if (rows.length) {
      const { error } = await client
        .from("tc_tasks")
        .upsert(rows, { onConflict: "workspace_id,client_key" });
      if (error) throw error;
    }
    const { data, error } = await client
      .from("tc_tasks")
      .select("id,client_key")
      .eq("workspace_id", config.workspaceId)
      .is("archived_at", null);
    if (error) throw error;
    taskIds = new Map((data || []).map((row) => [row.client_key, row.id]));
  }

  async function syncToCloud(retry = true) {
    if (!api.connected || (syncing && retry)) return;
    const payload = sharedPayload();
    if (payload === lastPayload) return;
    syncing = true;
    setStatus("Syncing…", "syncing");
    try {
      await upsertTasks();
      // Same row order every time, so two open copies of the app (Ram's and
      // Mel's, or two tabs) lock rows in the same order and can't deadlock.
      const occurrences = Object.values(db.records)
        .map(occurrenceRow)
        .filter(Boolean)
        .sort(
          (a, b) =>
            a.task_id.localeCompare(b.task_id) ||
            a.occurrence_date.localeCompare(b.occurrence_date),
        );
      for (let i = 0; i < occurrences.length; i += 250) {
        const { error } = await client
          .from("tc_task_occurrences")
          .upsert(occurrences.slice(i, i + 250), {
            onConflict: "task_id,occurrence_date",
          });
        if (error) throw error;
      }
      const { error: settingsError } = await client
        .from("tc_user_settings")
        .upsert(
          {
            workspace_id: config.workspaceId,
            user_id: api.userId,
            workday_start: db.settings.start,
            workday_end: db.settings.end,
            break_minutes: db.settings.breakMinutes,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "workspace_id,user_id" },
        );
      if (settingsError) throw settingsError;
      lastPayload = sharedPayload();
      setStatus("Saved", "connected");
    } catch (error) {
      // A deadlock (40P01) means another copy was saving at the same moment: try once more.
      if (retry && error?.code === "40P01") {
        await new Promise((resolve) => setTimeout(resolve, 800 + Math.random() * 800));
        return await syncToCloud(false);
      }
      console.error("Task Command sync failed", error);
      setStatus("Sync needs attention", "error");
      notify(error.message || "Unable to sync Task Command.");
    } finally {
      syncing = false;
    }
  }

  async function loadWorkspace() {
    if (!currentUser) return;
    setStatus("Loading workspace…", "syncing");
    const { data: member, error: memberError } = await client
      .from("tc_members")
      .select("workspace_id,staff_id,role,display_name")
      .eq("workspace_id", config.workspaceId)
      .maybeSingle(); // RLS only returns the signed-in staff member's own row
    if (memberError) throw memberError;
    if (!member) {
      membership = null;
      api.connected = false;
      accountCopy.innerHTML = `<strong>${esc(currentUser.email || "Signed in")}</strong>No workspace access`;
      accountButton.textContent = "Sign out";
      setStatus("Access not approved", "error");
      setLoginGate(
        true,
        "This account is signed in but has not been approved for this workspace.",
      );
      notify("This account has not been added to the Task Command workspace.");
      return;
    }
    membership = member;
    api.connected = true;
    api.role = member.role;
    api.userId = currentUser.id;
    api.displayName = member.display_name || currentUser.email || "Team member";
    api.staffId = member.staff_id || "";
    setSignedInUi();

    const { data: tasks, error: taskError } = await client
      .from("tc_tasks")
      .select(
        "id,client_key,name,note,category,link,start_date,start_time,duration_minutes,priority,recurrence,recurrence_days,non_negotiable,is_system,created_by,assigned_to",
      )
      .eq("workspace_id", config.workspaceId)
      .is("archived_at", null);
    if (taskError) throw taskError;
    taskIds = new Map((tasks || []).map((row) => [row.client_key, row.id]));

    applyingRemote = true;
    try {
      for (const row of tasks || []) {
        if (row.is_system) continue;
        const local = db.personal.find((task) => task.id === row.client_key);
        const mapped = {
          id: row.client_key,
          name: row.name,
          cat: row.category || "adhoc",
          date: row.start_date,
          time: hhmm(row.start_time) || "09:00",
          duration: row.duration_minutes,
          priority: row.priority,
          note: row.note || "",
          link: row.link || "",
          recurrence: row.recurrence || "none",
          days: row.recurrence_days || [],
          nonNegotiable: Boolean(row.non_negotiable),
          createdBy: row.created_by,
          assignedTo: row.assigned_to || "",
        };
        if (local) Object.assign(local, mapped);
        else db.personal.push(mapped);
      }

      const ids = (tasks || []).map((row) => row.id);
      if (ids.length) {
        // Paged: Supabase caps a response at 1000 rows, and occurrences grow daily.
        const occurrences = [];
        for (let from = 0; ; from += 1000) {
          const { data: page, error: occurrenceError } = await client
            .from("tc_task_occurrences")
            .select(
              "id,task_id,occurrence_date,status,planned_time,duration_minutes,priority,note,gates",
            )
            .in("task_id", ids)
            .order("id")
            .range(from, from + 999);
          if (occurrenceError) throw occurrenceError;
          occurrences.push(...(page || []));
          if (!page || page.length < 1000) break;
        }
        const keysById = new Map(
          (tasks || []).map((row) => [row.id, row.client_key]),
        );
        occurrenceIds = new Map();
        for (const row of occurrences || []) {
          const clientKey = keysById.get(row.task_id);
          if (!clientKey) continue;
          occurrenceIds.set(`${row.occurrence_date}:${clientKey}`, row.id);
          db.records[`${row.occurrence_date}:${clientKey}`] = {
            date: row.occurrence_date,
            id: clientKey,
            status: row.status,
            time: validTime(hhmm(row.planned_time))
              ? hhmm(row.planned_time)
              : undefined,
            duration: row.duration_minutes,
            priority: row.priority,
            note: row.note || "",
            gates: row.gates || [],
          };
        }

        const occurrenceIdList = (occurrences || []).map((row) => row.id);
        if (occurrenceIdList.length) {
          // Batched: hundreds of ids in one ?in=() URL is too long and fails with 400.
          const reviews = [];
          for (let i = 0; i < occurrenceIdList.length; i += 100) {
            const { data: batch, error: reviewError } = await client
              .from("tc_task_reviews")
              .select(
                "occurrence_id,status,note,requested_by,requested_at,reviewed_by,reviewed_at",
              )
              .in("occurrence_id", occurrenceIdList.slice(i, i + 100));
            if (reviewError) throw reviewError;
            reviews.push(...(batch || []));
          }
          const recordKeysByOccurrence = new Map(
            Array.from(occurrenceIds, ([key, id]) => [id, key]),
          );
          for (const review of reviews || []) {
            const recordKey = recordKeysByOccurrence.get(review.occurrence_id);
            const record = recordKey ? db.records[recordKey] : null;
            if (!record) continue;
            record.review = {
              status: review.status,
              note: review.note || "",
              requestedBy: review.requested_by,
              requestedAt: review.requested_at,
              reviewedBy: review.reviewed_by || "",
              reviewedAt: review.reviewed_at || "",
            };
          }
        }
      }

      const { data: settings, error: settingsError } = await client
        .from("tc_user_settings")
        .select("workday_start,workday_end,break_minutes")
        .eq("workspace_id", config.workspaceId)
        .eq("user_id", api.userId)
        .maybeSingle();
      if (settingsError) throw settingsError;
      if (settings) {
        db.settings = {
          start: settings.workday_start.slice(0, 5),
          end: settings.workday_end.slice(0, 5),
          breakMinutes: settings.break_minutes,
        };
      }
      originalSave();
      render();
      lastPayload = "";
    } finally {
      applyingRemote = false;
    }

    await syncToCloud();
    subscribeToWorkspace();
    await loadRequests();
  }

  function queueReload() {
    if (!api.connected || syncing) return;
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => loadWorkspace().catch(handleError), 800);
  }

  function subscribeToWorkspace() {
    if (realtimeChannel) client.removeChannel(realtimeChannel);
    realtimeChannel = client
      .channel(`task-command-${config.workspaceId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "tc_tasks" },
        queueReload,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "tc_task_occurrences" },
        queueReload,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "tc_task_reviews" },
        queueReload,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "tc_requests" },
        queueRequestReload,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "tc_request_updates" },
        queueRequestReload,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "tc_projects" },
        queueRequestReload,
      )
      .subscribe();
  }

  // ---- Mel Review requests -------------------------------------------------
  let requestReloadTimer = null;
  function queueRequestReload() {
    if (!api.connected) return;
    clearTimeout(requestReloadTimer);
    requestReloadTimer = setTimeout(
      () => loadRequests().catch(handleError),
      500,
    );
  }

  async function loadRequests() {
    if (!api.connected) return;
    const baseColumns =
      "id,title,details,link,priority,due_date,status,created_by,created_by_name,last_update,last_update_by_name,last_update_at,completed_at,created_at,updated_at,project_id,assigned_to,assigned_to_name";
    const fetchRequests = (columns) =>
      client
        .from("tc_requests")
        .select(columns)
        .eq("workspace_id", config.workspaceId)
        .order("updated_at", { ascending: false })
        .limit(500);
    let { data: requests, error } = await fetchRequests(
      `${baseColumns},kind,decision`,
    );
    // Before the Mel decisions migration is applied the columns don't exist (42703):
    // keep Projects working and leave Mel Review empty.
    api.decisionsReady = !error;
    if (error && error.code === "42703") {
      ({ data: requests, error } = await fetchRequests(baseColumns));
    }
    if (error) throw error;
    const [{ data: projects, error: projectError }, { data: people, error: peopleError }] =
      await Promise.all([
        client
          .from("tc_projects")
          .select("id,name,description,color,due_date,status,position,created_by,created_by_name,created_at")
          .eq("workspace_id", config.workspaceId)
          .order("position", { ascending: true })
          .order("created_at", { ascending: true }),
        client.rpc("tc_people", { ws: config.workspaceId }),
      ]);
    if (projectError) throw projectError;
    if (peopleError) throw peopleError;
    const ids = (requests || []).map((row) => row.id);
    const updates = new Map();
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error: updateError } = await client
        .from("tc_request_updates")
        .select("id,request_id,author_name,status,note,created_at")
        .in("request_id", ids.slice(i, i + 100))
        .order("created_at", { ascending: true });
      if (updateError) throw updateError;
      for (const row of data || []) {
        if (!updates.has(row.request_id)) updates.set(row.request_id, []);
        updates.get(row.request_id).push(row);
      }
    }
    api.requests = requests || [];
    api.projects = projects || [];
    api.people = people || [];
    api.requestUpdates = updates;
    api.requestsLoaded = true;
    renderWhenIdle();
  }

  // A live update shouldn't redraw the board while someone is typing a note
  // or a new task: wait until they leave the field, then redraw once.
  let renderPending = false;
  let waitingForBlur = false;
  function typingInBoard() {
    const el = document.activeElement;
    return Boolean(
      el &&
        el.closest?.("#taskList") &&
        (el.tagName === "TEXTAREA" ||
          (el.tagName === "INPUT" && el.type !== "checkbox")),
    );
  }
  function renderWhenIdle() {
    if (typeof render !== "function") return;
    if (!typingInBoard()) {
      renderPending = false;
      render();
      return;
    }
    renderPending = true;
    if (waitingForBlur) return;
    waitingForBlur = true;
    document.addEventListener(
      "focusout",
      () =>
        setTimeout(() => {
          waitingForBlur = false;
          if (renderPending) renderWhenIdle();
        }, 0),
      { once: true },
    );
  }

  function requireConnection() {
    if (!api.connected) throw Error("Sign in to use Projects.");
  }

  async function logUpdate(requestId, status, note) {
    const { error } = await client.from("tc_request_updates").insert({
      request_id: requestId,
      author_id: api.userId,
      author_name: api.displayName,
      status: status || null,
      note: String(note || "").slice(0, 2000),
    });
    if (error) throw error;
  }

  api.addRequest = async (fields) => {
    requireConnection();
    const { data, error } = await client
      .from("tc_requests")
      .insert({
        workspace_id: config.workspaceId,
        title: fields.title,
        details: fields.details || "",
        link: fields.link || null,
        priority: fields.priority === "high" ? "high" : "normal",
        due_date: fields.dueDate || null,
        status: "todo",
        created_by: api.userId,
        created_by_name: api.displayName,
        project_id: fields.projectId || null,
        ...ownerFields(fields.assignedTo),
      })
      .select("id")
      .single();
    if (error) throw error;
    const owner = personName(fields.assignedTo);
    await logUpdate(
      data.id,
      "todo",
      owner ? `Task added. Owner: ${owner}.` : "Task added.",
    );
    await loadRequests();
  };

  api.editRequest = async (id, fields) => {
    requireConnection();
    const { error } = await client
      .from("tc_requests")
      .update({
        title: fields.title,
        details: fields.details || "",
        link: fields.link || null,
        priority: fields.priority === "high" ? "high" : "normal",
        due_date: fields.dueDate || null,
        project_id: fields.projectId || null,
        ...ownerFields(fields.assignedTo),
      })
      .eq("id", id);
    if (error) throw error;
    await logUpdate(id, null, "Task details edited.");
    await loadRequests();
  };

  api.postRequestUpdate = async (id, status, note) => {
    requireConnection();
    const now = new Date().toISOString();
    const patch = {
      status,
      completed_at: status === "done" ? now : null,
    };
    if (note) {
      patch.last_update = String(note).slice(0, 2000);
      patch.last_update_by_name = api.displayName;
      patch.last_update_at = now;
    }
    const { error } = await client
      .from("tc_requests")
      .update(patch)
      .eq("id", id);
    if (error) throw error;
    await logUpdate(id, status, note);
    await loadRequests();
  };

  function personName(staffId) {
    return api.people.find((p) => p.staff_id === staffId)?.display_name || "";
  }
  function ownerFields(staffId) {
    return staffId
      ? { assigned_to: staffId, assigned_to_name: personName(staffId) || "Team member" }
      : { assigned_to: null, assigned_to_name: "" };
  }

  api.assignRequest = async (id, staffId) => {
    requireConnection();
    const { error } = await client
      .from("tc_requests")
      .update(ownerFields(staffId))
      .eq("id", id);
    if (error) throw error;
    const name = personName(staffId);
    await logUpdate(
      id,
      null,
      !staffId
        ? "Owner removed."
        : staffId === api.staffId
          ? `${name || api.displayName} took this on.`
          : `Assigned to ${name}.`,
    );
    await loadRequests();
  };

  api.moveRequest = async (id, projectId) => {
    requireConnection();
    const { error } = await client
      .from("tc_requests")
      .update({ project_id: projectId || null })
      .eq("id", id);
    if (error) throw error;
    const name = api.projects.find((p) => p.id === projectId)?.name;
    await logUpdate(id, null, name ? `Moved to ${name}.` : "Moved to General.");
    await loadRequests();
  };

  function projectRow(fields) {
    return {
      name: fields.name,
      description: fields.description || "",
      color: /^#[0-9a-f]{6}$/i.test(fields.color || "") ? fields.color : "#c8102e",
      due_date: fields.dueDate || null,
      status: fields.status === "done" ? "done" : "active",
    };
  }

  api.addProject = async (fields) => {
    requireConnection();
    const position =
      Math.max(0, ...api.projects.map((p) => Number(p.position) || 0)) + 1;
    const { data, error } = await client
      .from("tc_projects")
      .insert({
        workspace_id: config.workspaceId,
        ...projectRow(fields),
        position,
        created_by: api.userId,
        created_by_name: api.displayName,
      })
      .select("id")
      .single();
    if (error) throw error;
    await loadRequests();
    return data.id;
  };

  api.editProject = async (id, fields) => {
    requireConnection();
    const { error } = await client
      .from("tc_projects")
      .update(projectRow(fields))
      .eq("id", id);
    if (error) throw error;
    await loadRequests();
  };

  api.deleteProject = async (id) => {
    requireConnection();
    const { error } = await client.from("tc_projects").delete().eq("id", id);
    if (error) throw error;
    await loadRequests();
  };

  // ---- Mel Review: decisions from the Clubworx Analysis ----------------------
  function requireDecisions() {
    requireConnection();
    if (!api.decisionsReady)
      throw Error("Mel Review needs a quick database update first. Ask Ram/Claude to apply it.");
  }
  function decisionRow(fields) {
    const options = (fields.options || [])
      .map((o) => String(o || "").trim().slice(0, 200))
      .filter(Boolean)
      .slice(0, 4);
    const recommended = Number.isInteger(fields.recommended) &&
      fields.recommended >= 0 && fields.recommended < options.length
      ? fields.recommended
      : null;
    return {
      title: String(fields.title || "").trim().slice(0, 160),
      details: String(fields.found || "").slice(0, 4000),
      link: fields.link || null,
      priority: fields.priority === "high" ? "high" : "normal",
      due_date: fields.dueDate || null,
      decision: {
        topic: String(fields.topic || "Other").slice(0, 60),
        member: String(fields.member || "").trim().slice(0, 120),
        options,
        recommended,
      },
    };
  }

  api.addDecision = async (fields) => {
    requireDecisions();
    const row = decisionRow(fields);
    const { data, error } = await client
      .from("tc_requests")
      .insert({
        workspace_id: config.workspaceId,
        ...row,
        kind: "decision",
        status: "review",
        created_by: api.userId,
        created_by_name: api.displayName,
        ...ownerFields(api.staffId),
      })
      .select("id")
      .single();
    if (error) throw error;
    await logUpdate(data.id, "review", "Sent to Mel for a decision.");
    await loadRequests();
  };

  api.editDecision = async (id, fields) => {
    requireDecisions();
    const current = api.requests.find((q) => q.id === id);
    const row = decisionRow(fields);
    // Keep Mel's answer (if any) when Ram fixes a typo.
    row.decision = { ...(current?.decision || {}), ...row.decision };
    const { error } = await client.from("tc_requests").update(row).eq("id", id);
    if (error) throw error;
    await logUpdate(id, null, "Decision details edited.");
    await loadRequests();
  };

  // Every step of a decision: Mel answers, asks a question, Ram replies or actions it.
  api.updateDecision = async (id, status, note, decisionPatch = null) => {
    requireDecisions();
    const current = api.requests.find((q) => q.id === id);
    const now = new Date().toISOString();
    const patch = {
      status,
      completed_at: status === "done" ? now : null,
    };
    if (decisionPatch)
      patch.decision = { ...(current?.decision || {}), ...decisionPatch };
    if (note) {
      patch.last_update = String(note).slice(0, 2000);
      patch.last_update_by_name = api.displayName;
      patch.last_update_at = now;
    }
    const { error } = await client.from("tc_requests").update(patch).eq("id", id);
    if (error) throw error;
    await logUpdate(id, status, note);
    await loadRequests();
  };

  api.deleteRequest = async (id) => {
    requireConnection();
    const { error } = await client.from("tc_requests").delete().eq("id", id);
    if (error) throw error;
    await loadRequests();
  };

  function handleError(error) {
    console.error("Task Command cloud error", error);
    setStatus("Cloud connection error", "error");
    notify(error.message || "Unable to load the shared workspace.");
  }

  api.deleteTask = async (clientKey) => {
    if (!api.connected) return;
    const id = taskIds.get(clientKey);
    if (!id) return;
    const { error } = await client.from("tc_tasks").delete().eq("id", id);
    if (error) {
      notify(error.message || "You cannot delete this task.");
      throw error;
    }
    taskIds.delete(clientKey);
  };

  api.saveReview = async (record, status, note = "") => {
    if (!api.connected) return;
    await syncToCloud();
    const taskId = taskIds.get(record.id);
    if (!taskId) throw Error("This task has not synced yet.");

    const recordKey = `${record.date}:${record.id}`;
    let occurrenceId = occurrenceIds.get(recordKey);
    if (!occurrenceId) {
      const { data, error } = await client
        .from("tc_task_occurrences")
        .select("id")
        .eq("task_id", taskId)
        .eq("occurrence_date", record.date)
        .maybeSingle();
      if (error) throw error;
      occurrenceId = data?.id;
      if (occurrenceId) occurrenceIds.set(recordKey, occurrenceId);
    }
    if (!occurrenceId) throw Error("Save the task before requesting review.");

    const now = new Date().toISOString();
    const existing = record.review || {};
    const requestRow = {
      occurrence_id: occurrenceId,
      status,
      note: String(note || "").slice(0, 2000),
      requested_by:
        status === "ready" ? api.userId : existing.requestedBy || "",
      requested_at: status === "ready" ? now : existing.requestedAt || now,
      reviewed_by: status === "ready" ? null : api.userId,
      reviewed_at: status === "ready" ? null : now,
    };

    const query = existing.status && existing.status !== "not_requested"
      ? client
          .from("tc_task_reviews")
          .update(requestRow)
          .eq("occurrence_id", occurrenceId)
      : client.from("tc_task_reviews").insert(requestRow);
    const { error } = await query;
    if (error) throw error;
    setStatus("Review saved", "connected");
  };

  accountButton.onclick = async () => {
    if (currentUser) {
      await client.auth.signOut();
      return;
    }
    authStatus.textContent = "";
    authDialog.showModal();
  };

  // Same logins as the NMS app: "<username>@staff.urbanmuaythai.com" in Supabase Auth.
  function loginEmail(username) {
    const value = username.trim().toLowerCase();
    return value.includes("@") ? value : `${value}@staff.urbanmuaythai.com`;
  }

  async function signIn(form, statusElement, event) {
    event.preventDefault();
    const username = form.elements.username.value;
    const password = form.elements.password.value;
    statusElement.textContent = "Signing in…";
    const { error } = await client.auth.signInWithPassword({
      email: loginEmail(username),
      password,
    });
    form.elements.password.value = "";
    if (error) {
      statusElement.textContent = /invalid/i.test(error.message)
        ? "Wrong username or password. Use the same login as the NMS app."
        : error.message;
      return;
    }
    statusElement.textContent = "";
    if (form === authForm) authDialog.close();
  }

  authForm.onsubmit = (event) => signIn(authForm, authStatus, event);
  loginForm.onsubmit = (event) => signIn(loginForm, loginStatus, event);

  client.auth.onAuthStateChange((_event, session) => {
    currentUser = session?.user || null;
    if (!currentUser) {
      membership = null;
      api.connected = false;
      api.role = "local";
      api.userId = "";
      api.displayName = "";
      api.requests = [];
      api.requestUpdates = new Map();
      api.requestsLoaded = false;
      api.staffId = "";
      api.projects = [];
      api.people = [];
      if (realtimeChannel) client.removeChannel(realtimeChannel);
      realtimeChannel = null;
      setLocalUi("Signed out · local preview");
      setLoginGate(true);
      return;
    }
    loadWorkspace().catch(handleError);
  });

  client.auth.getSession().then(({ data, error }) => {
    if (error) return handleError(error);
    currentUser = data.session?.user || null;
    if (currentUser) loadWorkspace().catch(handleError);
    else {
      setLocalUi("Ready to sign in");
      setLoginGate(true);
    }
  });
})();
