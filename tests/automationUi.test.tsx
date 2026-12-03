// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutomationEditor } from '../src/renderer/components/AutomationEditor';
import type { AutomationDef } from '../src/shared/automations';

const api = {
  updateSettings: vi.fn(async () => ({})),
  testAutomation: vi.fn(async () => ({ code: 0, output: 'sent\n', timedOut: false })),
};
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { unimux: unknown }).unimux = api;
});

let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
});
async function render(list: AutomationDef[]) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<AutomationEditor automations={list} />));
}
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
const setValue = (el: HTMLInputElement | HTMLSelectElement, v: string) => {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, v);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
};

describe('E10: Settings -> Automations', () => {
  it('says nothing runs until a hook is added and switched on', async () => {
    await render([]);
    expect(host.textContent).toMatch(/No automations/);
    expect(host.textContent).toMatch(/UNIMUX_EVENT/);
  });

  it('adds a hook switched off, with the event and command', async () => {
    await render([]);
    await act(async () => button('Add automation')!.click());
    await act(async () => setValue(host.querySelector<HTMLSelectElement>('select[name="automation-event"]')!, 'waiting'));
    await act(async () => setValue(host.querySelector<HTMLInputElement>('input[name="automation-command"]')!, 'curl -d "%UNIMUX_MESSAGE%" ntfy.sh/me'));
    await act(async () => button('Save')!.click());
    expect(api.updateSettings).toHaveBeenLastCalledWith({
      automations: [{ id: expect.any(String), event: 'waiting', command: 'curl -d "%UNIMUX_MESSAGE%" ntfy.sh/me', enabled: false }],
    });
  });

  it('switches a hook on and off, removes it, and tests it with sample data', async () => {
    const list: AutomationDef[] = [{ id: 'a', event: 'error', command: 'notify-error', enabled: false }];
    await render(list);
    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(api.updateSettings).toHaveBeenLastCalledWith({ automations: [{ ...list[0], enabled: true }] });
    await act(async () => button('Test')!.click());
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(api.testAutomation).toHaveBeenCalledWith({ event: 'error', command: 'notify-error' });
    expect(host.textContent).toContain('exit 0');
    expect(host.textContent).toContain('sent');
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Remove notify-error"]')!.click());
    expect(api.updateSettings).toHaveBeenLastCalledWith({ automations: [] });
  });
});
