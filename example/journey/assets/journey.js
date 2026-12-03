'use strict';

const main = document.querySelector('[data-step]');
const key = 'prototype-example-registration';
const labels = new Map([['yes', '参加'], ['no', '暂不参加']]);

function readDraft() {
  try {
    const draft = JSON.parse(sessionStorage.getItem(key));
    if (typeof draft?.name === 'string' && draft.name.trim() && draft.name.length <= 40 &&
        labels.has(draft.attendance)) return draft;
  } catch {}
  return null;
}

const draft = readDraft();
if (main.dataset.step === 'start') {
  const form = main.querySelector('form');
  if (draft) {
    form.elements.name.value = draft.name;
    form.elements.attendance.value = draft.attendance;
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    const values = new FormData(form);
    sessionStorage.setItem(key, JSON.stringify({
      name: values.get('name').trim(),
      attendance: values.get('attendance'),
      confirmed: false
    }));
    location.assign('./review.html');
  });
} else if (draft && main.dataset.step === 'review') {
  main.querySelector('[data-empty]').hidden = true;
  main.querySelector('[data-draft]').hidden = false;
  main.querySelector('[data-name]').textContent = draft.name;
  main.querySelector('[data-attendance]').textContent = labels.get(draft.attendance);
  main.querySelector('[data-branch]').textContent = draft.attendance === 'yes'
    ? '提交后记录参加。' : '提交后记录暂不参加。';
  main.querySelector('[data-confirm]').addEventListener('click', () => {
    sessionStorage.setItem(key, JSON.stringify({ ...draft, confirmed: true }));
    location.assign('./complete.html');
  });
} else if (draft?.confirmed === true && main.dataset.step === 'complete') {
  main.querySelector('[data-empty]').hidden = true;
  main.querySelector('[data-result]').hidden = false;
  main.querySelector('[data-outcome]').textContent = draft.attendance === 'yes'
    ? draft.name + '，已记录参加。' : draft.name + '，已记录暂不参加。';
  main.querySelector('[data-reset]').addEventListener('click', () => {
    sessionStorage.removeItem(key);
    location.assign('./start.html');
  });
}
