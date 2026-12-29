// 跨设备同步设置与状态面板。同步算法在 GitHubSyncEngine（github-sync.js），这里只负责表单和状态显示。

import { escapeHtml, formatDateTime } from "./util.js";
import { defaultGitHubConfig, githubRepoLabel } from "./github-sync.js";

const VISUAL_STATE = {
  off: "idle",
  idle: "idle",
  syncing: "syncing",
  success: "success",
  error: "error",
  offline: "error",
};

function lastSyncText(info) {
  return info && info.lastSync
    ? `上次成功同步：${formatDateTime(info.lastSync)}`
    : "尚未成功同步";
}

function statusCard(info) {
  const state = VISUAL_STATE[info.state] || "idle";
  return (
    `<div class="sync-status-card" data-sync-status data-state="${state}">` +
    `<span class="sync-status-dot"></span>` +
    `<div class="sync-status-text">` +
    `<strong data-sync-strong>${escapeHtml(info.text || "同步状态")}</strong>` +
    `<small data-sync-small>${escapeHtml(lastSyncText(info))}</small>` +
    `</div></div>`
  );
}

function formHtml(config, info) {
  // 第一次配置时默认打开同步：填入令牌直接保存即可，少一步勾选。
  const enabled = config.enabled || !config.token;
  const auto = config.auto !== false;
  const token = config.token || "";
  const repo = githubRepoLabel(config);
  const branch = config.branch || "main";
  const path = config.path || "notes.json";
  return (
    `<form id="syncForm" class="sync-form" novalidate>` +
    statusCard(info) +
    `<div class="sync-repo-card">` +
    `<span class="sync-repo-label">同步到你的私有 GitHub 数据仓库</span>` +
    `<strong>${escapeHtml(repo)}</strong>` +
    `<small>分支 ${escapeHtml(branch)} · 数据文件 ${escapeHtml(path)}</small>` +
    `</div>` +
    `<label class="check-line"><input type="checkbox" name="enabled"${enabled ? " checked" : ""}>` +
    `<span>开启跨设备同步（把本机修改合并到私有数据仓库）</span></label>` +
    `<div class="form-field">` +
    `<label class="form-label" for="syncToken">GitHub 令牌</label>` +
    `<div class="form-row">` +
    `<input class="form-input" id="syncToken" name="token" type="password" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" value="${escapeHtml(token)}" placeholder="粘贴 GitHub 令牌">` +
    `<button class="text-btn" type="button" data-sync-toggle-key>显示</button>` +
    `</div>` +
    `<p class="form-hint">每台设备填同一串令牌即可；令牌只保存在本机浏览器，不会写进公开网页。同步范围是私有仓库里的 <code>${escapeHtml(path)}</code>。</p>` +
    `</div>` +
    `<label class="check-line"><input type="checkbox" name="auto"${auto ? " checked" : ""}>` +
    `<span>自动检查并合并（打开应用、修改后、联网恢复后和每 60 秒检查一次）</span></label>` +
    `<p class="form-error" data-sync-error></p>` +
    `<details class="sync-setup">` +
    `<summary>怎么在 iPhone 和 iPad 上设置？</summary>` +
    `<ol>` +
    `<li>用 Safari 打开 GitHub Pages 地址（形如 <code>https://你的用户名.github.io/shangan-notes/</code>），再点「分享 → 添加到主屏幕」。</li>` +
    `<li>打开 App，点右上角云朵或侧栏的「同步设置」，填入同一串 <b>GitHub 令牌</b>，开启同步并保存。</li>` +
    `<li>手机不需要登录 GitHub，也不需要和电脑在同一个 Wi-Fi；打开 App 时就会自动拉取远端修改。</li>` +
    `<li>两台设备都离线改了同一条笔记时，后同步的一方会保留内容并生成「冲突副本」，不会悄悄覆盖。</li>` +
    `</ol>` +
    `</details>` +
    `</form>`
  );
}

export function createSyncUI(ctx) {
  let statusCardEl = null;
  let handle = null;
  let closed = true;
  let latestStatus = { state: "off", text: "仅保存在本机", lastSync: 0 };

  function paintStatus(info) {
    if (!statusCardEl) return;
    const state = VISUAL_STATE[info.state] || "idle";
    statusCardEl.dataset.state = state;
    const strong = statusCardEl.querySelector("[data-sync-strong]");
    const small = statusCardEl.querySelector("[data-sync-small]");
    if (strong) strong.textContent = info.text || "同步状态";
    if (small) small.textContent = lastSyncText(info);
  }

  function updateStatus(info) {
    if (!info) return;
    latestStatus = {
      state: info.state || "off",
      text: info.text || "同步状态",
      lastSync: info.lastSync || 0,
    };
    paintStatus(latestStatus);
  }

  async function handleSubmit(event, form, saveButton, formError, closedFlag) {
    event.preventDefault();
    if (!form || !saveButton || saveButton.disabled) return;
    formError.textContent = "";

    const enabled = Boolean(form.elements.namedItem("enabled").checked);
    const auto = Boolean(form.elements.namedItem("auto").checked);
    const token = String(form.elements.namedItem("token").value || "").trim();

    if (enabled && !token) {
      formError.textContent = "请填写 GitHub 令牌（只需填一次，之后自动同步）。";
      if (form.elements.namedItem("token")) form.elements.namedItem("token").focus();
      return;
    }

    const engine = ctx.engine;
    if (!engine) {
      formError.textContent = "同步引擎还没有准备好，请稍后再试。";
      return;
    }

    saveButton.disabled = true;
    saveButton.textContent = "保存中…";
    const errorText = (error) => (error && error.message) || String(error || "未知错误");
    try {
      await engine.saveConfig({ enabled, token, auto });
      if (closedFlag.value) return;

      if (!engine.isEnabled()) {
        ctx.toast("同步设置已保存，同步未开启", "success");
        handle && handle.close();
        return;
      }

      saveButton.textContent = "同步中…";
      const result = await engine.syncNow({ manual: true });
      if (closedFlag.value) return;

      if (result && result.busy) {
        ctx.toast("同步正在进行，完成后会更新状态", "info");
        handle && handle.close();
        return;
      }
      if (result && result.ok === false) {
        formError.textContent = result.error || "同步失败，请检查网络和 GitHub 令牌。";
        return;
      }
      ctx.toast("同步完成", "success");
      handle && handle.close();
    } catch (error) {
      console.error(error);
      if (closedFlag.value) return;
      formError.textContent = `保存或同步失败：${errorText(error)}`;
    } finally {
      if (!closedFlag.value && saveButton) {
        saveButton.disabled = false;
        const enabledNow = form && form.elements.namedItem("enabled").checked;
        saveButton.textContent = enabledNow ? "保存并同步" : "保存";
      }
    }
  }

  function open() {
    const engine = ctx.engine;
    if (!engine) {
      ctx.toast("同步引擎还没有准备好", "error");
      return;
    }
    if (handle) handle.close();
    try {
      engine.emitStatus();
    } catch (error) {
      console.error(error);
    }

    const config = engine.config || defaultGitHubConfig();
    let modal;
    closed = false;
    modal = ctx.openModal({
      title: "跨设备同步",
      subtitle: "私有 GitHub 数据仓库 · iPhone / iPad / 电脑自动合并",
      body: formHtml(config, latestStatus),
      footer:
        `<button class="btn ghost" type="button" data-sync-cancel>取消</button>` +
        (engine.isEnabled()
          ? `<button class="btn ghost" type="button" data-sync-now>立即同步</button>`
          : "") +
        `<button class="btn primary" type="submit" form="syncForm" data-sync-save>保存并同步</button>`,
      size: "wide",
      initialFocus: "#syncToken",
      onClose: () => {
        if (handle === modal) {
          handle = null;
          closed = true;
        }
        statusCardEl = null;
      },
    });
    handle = modal;

    const form = modal.bodyEl.querySelector("#syncForm");
    const saveButton = modal.root.querySelector("[data-sync-save]");
    const cancelButton = modal.root.querySelector("[data-sync-cancel]");
    const toggleKey = modal.bodyEl.querySelector("[data-sync-toggle-key]");
    const formError = modal.bodyEl.querySelector("[data-sync-error]");
    statusCardEl = modal.bodyEl.querySelector("[data-sync-status]");
    const closedFlag = { get value() { return closed; } };

    if (statusCardEl) paintStatus(latestStatus);

    if (form && saveButton) {
      const enabledCheck = form.elements.namedItem("enabled");
      const updateButton = () => {
        if (!saveButton.disabled) saveButton.textContent = enabledCheck.checked ? "保存并同步" : "保存";
      };
      enabledCheck.addEventListener("change", updateButton);
      updateButton();

      form.addEventListener("submit", (event) => handleSubmit(event, form, saveButton, formError, closedFlag));
      form.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && event.target.tagName !== "BUTTON") {
          event.preventDefault();
          if (typeof form.requestSubmit === "function") form.requestSubmit();
        }
      });
      form.addEventListener("input", () => {
        if (formError && formError.textContent) formError.textContent = "";
      });
    }

    if (toggleKey) {
      toggleKey.addEventListener("click", () => {
        const keyInput = modal.bodyEl.querySelector("#syncToken");
        if (!keyInput) return;
        const showing = keyInput.type === "text";
        keyInput.type = showing ? "password" : "text";
        toggleKey.textContent = showing ? "显示" : "隐藏";
      });
    }
    if (cancelButton) cancelButton.addEventListener("click", () => handle && handle.close());

    const nowButton = modal.root.querySelector("[data-sync-now]");
    if (nowButton) {
      nowButton.addEventListener("click", async () => {
        if (formError) formError.textContent = "";
        if (!engine.isEnabled()) {
          if (formError) formError.textContent = "请先开启同步并保存设置。";
          return;
        }
        const originalLabel = nowButton.textContent;
        nowButton.disabled = true;
        nowButton.textContent = "同步中…";
        try {
          const result = await engine.syncNow({ manual: true });
          if (closed) return;
          if (result && result.busy) {
            ctx.toast("同步正在进行，完成后会更新状态", "info");
          } else if (result && result.ok === false) {
            if (formError) {
              formError.textContent = result.error || "同步失败，请检查网络和 GitHub 令牌。";
            }
          } else {
            ctx.toast("同步完成", "success");
          }
        } catch (error) {
          console.error(error);
          if (!closed && formError) {
            formError.textContent = `同步失败：${(error && error.message) || String(error || "未知错误")}`;
          }
        } finally {
          if (!closed) {
            nowButton.disabled = false;
            nowButton.textContent = originalLabel;
          }
        }
      });
    }
  }

  return { open, updateStatus };
}
