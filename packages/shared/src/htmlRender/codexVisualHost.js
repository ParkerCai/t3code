let widgetState = null;

window.openai = {
  get widgetState() {
    return widgetState;
  },
  setWidgetState(state) {
    widgetState = state ?? null;
    return Promise.resolve();
  },
  sendFollowUpMessage() {
    return Promise.reject(new Error("Follow-up messages from a visual are not supported here."));
  },
};

function labelIconButtons() {
  for (const icon of document.querySelectorAll("[data-lucide]")) {
    const control = icon.closest("button,a");
    const label = control?.getAttribute("aria-label") ?? control?.dataset.tooltip;
    if (label && control.textContent.trim() === "") control.append(label);
  }
}
window.lucide = { createIcons: labelIconButtons };
document.addEventListener("DOMContentLoaded", labelIconButtons);

function showTooltipAsTitle({ target }) {
  const trigger = target.closest?.("[data-tooltip]");
  if (trigger) trigger.title = trigger.dataset.tooltip;
}
document.addEventListener("pointerover", showTooltipAsTitle);
document.addEventListener("focusin", showTooltipAsTitle);

const tabsOf = (tab) => [
  ...(tab.closest('[role="tablist"]')?.querySelectorAll('[role="tab"]') ?? []),
];
const isDisabled = (tab) => tab.disabled || tab.getAttribute("aria-disabled") === "true";

function selectTab(tab) {
  const tabs = tabsOf(tab);
  const shown = tab.getAttribute("aria-controls");
  for (const other of tabs) {
    const selected = other === tab;
    other.classList.toggle("active", selected);
    other.setAttribute("aria-selected", String(selected));
    other.tabIndex = selected ? 0 : -1;
    const panelId = other.getAttribute("aria-controls");
    const panel = panelId && document.getElementById(panelId);
    if (!panel) continue;
    panel.hidden = panelId !== shown;
    if (selected) panel.setAttribute("aria-labelledby", tab.id);
  }
}

document.addEventListener("click", ({ target }) => {
  const tab = target.closest?.('[role="tablist"] [role="tab"]');
  if (tab && !isDisabled(tab)) selectTab(tab);
});

document.addEventListener("keydown", (event) => {
  const tab = event.target.closest?.('[role="tablist"] [role="tab"]');
  if (!tab) return;
  const tabs = tabsOf(tab).filter((other) => !isDisabled(other));
  const at = tabs.indexOf(tab);
  const next = {
    ArrowRight: tabs[(at + 1) % tabs.length],
    ArrowLeft: tabs.at(at - 1),
    Home: tabs[0],
    End: tabs.at(-1),
  }[event.key];
  if (!next) return;
  event.preventDefault();
  next.focus();
  next.click();
});
