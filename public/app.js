import { pathInputValueForSnapshot } from "./ui-state.js";

const driveSelect = document.querySelector("#drive-select");
const pathInput = document.querySelector("#path-input");
const scanForm = document.querySelector("#scan-form");
const scanButton = document.querySelector("#scan-button");
const pauseButton = document.querySelector("#pause-button");
const resumeButton = document.querySelector("#resume-button");
const currentPath = document.querySelector("#current-path");
const scanStatus = document.querySelector("#scan-status");
const totalSize = document.querySelector("#total-size");
const directoryProgress = document.querySelector("#directory-progress");
const errorCount = document.querySelector("#error-count");
const resultBody = document.querySelector("#result-body");
const breadcrumbs = document.querySelector("#breadcrumbs");

let activeJobId = null;
let viewPath = "";
let pollTimer = null;

init();

async function init() {
  scanForm.addEventListener("submit", (event) => {
    event.preventDefault();
    startScan(pathInput.value.trim());
  });

  driveSelect.addEventListener("change", () => {
    pathInput.value = driveSelect.value;
  });

  pauseButton.addEventListener("click", pauseScan);
  resumeButton.addEventListener("click", resumeScan);

  await loadDrives();
}

async function loadDrives() {
  try {
    const response = await fetch("/api/drives");
    const { drives } = await response.json();

    driveSelect.innerHTML = drives.map((drive) => `<option value="${escapeHtml(drive.path)}">${escapeHtml(drive.label)}</option>`).join("");

    const defaultDrive = drives.find((drive) => drive.path.toUpperCase() === "C:\\") || drives[0];
    if (defaultDrive) {
      pathInput.value = defaultDrive.path;
      driveSelect.value = defaultDrive.path;
    }
  } catch (error) {
    showMessage(`加载盘符失败：${error.message}`);
  }
}

async function startScan(targetPath) {
  if (!targetPath) {
    showMessage("请输入要扫描的路径");
    return;
  }

  stopPolling();
  activeJobId = null;
  viewPath = targetPath;
  setLoading(targetPath);

  try {
    const response = await fetch(`/api/scan/start?path=${encodeURIComponent(targetPath)}`, { method: "POST" });
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || "扫描启动失败");
    }

    activeJobId = payload.jobId;
    renderSnapshot(payload);
    startPolling();
  } catch (error) {
    showMessage(`扫描启动失败：${error.message}`);
    updateControls("idle");
  }
}

async function loadSnapshot(nextViewPath = viewPath) {
  if (!activeJobId) {
    return;
  }

  try {
    const response = await fetch(`/api/scan/status?jobId=${encodeURIComponent(activeJobId)}&path=${encodeURIComponent(nextViewPath)}`);
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || "状态读取失败");
    }

    viewPath = payload.path;
    renderSnapshot(payload);
  } catch (error) {
    showMessage(`状态读取失败：${error.message}`);
  }
}

async function pauseScan() {
  if (!activeJobId) {
    return;
  }

  const response = await fetch(`/api/scan/pause?jobId=${encodeURIComponent(activeJobId)}&path=${encodeURIComponent(viewPath)}`, { method: "POST" });
  const payload = await response.json();
  if (response.ok) {
    renderSnapshot(payload);
  }
}

async function resumeScan() {
  if (!activeJobId) {
    return;
  }

  const response = await fetch(`/api/scan/resume?jobId=${encodeURIComponent(activeJobId)}&path=${encodeURIComponent(viewPath)}`, { method: "POST" });
  const payload = await response.json();
  if (response.ok) {
    renderSnapshot(payload);
    startPolling();
  }
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(() => {
    loadSnapshot();
  }, 800);
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function renderSnapshot(data) {
  currentPath.textContent = data.path;
  scanStatus.textContent = statusLabel(data.status);
  totalSize.textContent = data.sizeText;
  directoryProgress.textContent = `${data.scannedDirectories}/${data.directories}，待扫 ${data.pendingDirectories}`;
  errorCount.textContent = String(data.errors || 0);
  pathInput.value = pathInputValueForSnapshot(data);
  renderBreadcrumbs(data.path, data.rootPath);
  updateControls(data.status);

  if (data.status === "completed") {
    stopPolling();
  }

  if (!data.current.scanned) {
    resultBody.innerHTML = `<tr><td colspan="5" class="empty">该目录已发现，正在等待扫描完成后显示子项</td></tr>`;
    return;
  }

  if (!data.current.children.length) {
    resultBody.innerHTML = `<tr><td colspan="5" class="empty">当前目录没有可统计的子项</td></tr>`;
    return;
  }

  resultBody.innerHTML = data.current.children.map(renderRow).join("");
  bindRowActions();
}

function renderRow(item) {
  const canEnter = item.type === "directory" && !item.inaccessible;
  const warning = item.warning ? `<span class="warning">${escapeHtml(item.warning)}</span>` : "";
  const classes = item.inaccessible ? "inaccessible" : "";

  return `
    <tr data-path="${escapeHtml(item.path)}" data-type="${escapeHtml(item.type)}">
      <td>
        <button class="name-button ${classes}" type="button" ${canEnter ? "" : "disabled"} title="${escapeHtml(item.path)}">
          <span class="icon" aria-hidden="true">${iconFor(item.type)}</span>
          <span class="name-label">${escapeHtml(item.name)}</span>
        </button>
        ${warning}
      </td>
      <td>${typeLabel(item.type)}</td>
      <td>${scanStateLabel(item)}</td>
      <td class="size-col">${escapeHtml(item.sizeText)}</td>
      <td>
        <div class="actions">
          <button class="secondary reveal-button" type="button">打开</button>
          <button class="secondary copy-button" type="button">复制路径</button>
        </div>
      </td>
    </tr>
  `;
}

function bindRowActions() {
  document.querySelectorAll(".name-button").forEach((button) => {
    button.addEventListener("click", () => {
      const row = button.closest("tr");
      if (row.dataset.type === "directory") {
        loadSnapshot(row.dataset.path);
      }
    });
  });

  document.querySelectorAll(".reveal-button").forEach((button) => {
    button.addEventListener("click", async () => {
      const row = button.closest("tr");
      await fetch(`/api/reveal?path=${encodeURIComponent(row.dataset.path)}`);
    });
  });

  document.querySelectorAll(".copy-button").forEach((button) => {
    button.addEventListener("click", async () => {
      const row = button.closest("tr");
      await navigator.clipboard.writeText(row.dataset.path);
      button.textContent = "已复制";
      setTimeout(() => {
        button.textContent = "复制路径";
      }, 1000);
    });
  });
}

function renderBreadcrumbs(path, rootPath) {
  const crumbs = buildCrumbs(path, rootPath);
  breadcrumbs.innerHTML = crumbs.map((crumb) => `<button class="secondary" type="button" data-path="${escapeHtml(crumb.path)}">${escapeHtml(crumb.label)}</button>`).join("");
  breadcrumbs.querySelectorAll("button").forEach((button) => {
    button.addEventListener("click", () => loadSnapshot(button.dataset.path));
  });
}

function buildCrumbs(path, rootPath) {
  const root = rootPath || path;
  if (!path.startsWith(root)) {
    return [{ label: path, path }];
  }

  const crumbs = [{ label: root, path: root }];
  const rest = path.slice(root.length).split(/[\\/]+/).filter(Boolean);
  let current = root;

  for (const part of rest) {
    current = current.endsWith("\\") || current.endsWith("/") ? `${current}${part}` : `${current}\\${part}`;
    crumbs.push({ label: part, path: current });
  }

  return crumbs;
}

function setLoading(targetPath) {
  currentPath.textContent = targetPath;
  scanStatus.textContent = "启动中";
  totalSize.textContent = "0 B";
  directoryProgress.textContent = "-";
  errorCount.textContent = "-";
  resultBody.innerHTML = `<tr><td colspan="5" class="empty">正在启动后台递归扫描</td></tr>`;
  updateControls("running");
}

function showMessage(message) {
  resultBody.innerHTML = `<tr><td colspan="5" class="empty">${escapeHtml(message)}</td></tr>`;
}

function updateControls(status) {
  const hasJob = Boolean(activeJobId);
  scanButton.disabled = status === "running";
  pauseButton.disabled = !hasJob || status !== "running";
  resumeButton.disabled = !hasJob || status !== "paused";
}

function statusLabel(status) {
  const labels = {
    idle: "未开始",
    running: "扫描中",
    paused: "已暂停",
    completed: "已完成"
  };
  return labels[status] || status;
}

function scanStateLabel(item) {
  if (item.type !== "directory") {
    return "-";
  }
  if (item.inaccessible) {
    return "不可访问";
  }
  if (item.scanned) {
    return "已扫描";
  }
  if (item.scanning) {
    return "扫描中";
  }
  return "待扫描";
}

function typeLabel(type) {
  const labels = {
    directory: "文件夹",
    file: "文件",
    link: "链接",
    other: "其他",
    unknown: "未知"
  };
  return labels[type] || type;
}

function iconFor(type) {
  const icons = {
    directory: "▣",
    file: "□",
    link: "↗",
    other: "◇",
    unknown: "?"
  };
  return icons[type] || "?";
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
