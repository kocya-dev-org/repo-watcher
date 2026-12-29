import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

export async function renderReact(element: React.ReactElement) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  document.body.appendChild(container);

  let root: Root | null = createRoot(container);

  await act(async () => {
    root?.render(element);
  });
  await flushPromises();

  return {
    container,
    async rerender(nextElement: React.ReactElement) {
      await act(async () => {
        root?.render(nextElement);
      });
    },
    async unmount() {
      await act(async () => {
        root?.unmount();
        root = null;
      });
      container.remove();
    },
  };
}

export async function flushPromises() {
  await act(async () => {
    // 保存状態の更新は、ロック、読み取り、書き込みと続くため、数回では終わらない
    for (let turn = 0; turn < 50; turn += 1) {
      await Promise.resolve();
    }
  });
}
