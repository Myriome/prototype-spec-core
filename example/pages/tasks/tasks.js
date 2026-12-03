'use strict';

const form = document.querySelector('form');
const title = document.querySelector('#task-title');
const status = document.querySelector('#task-status');
const empty = document.querySelector('#task-empty');
const tasks = document.querySelector('#tasks');

form.addEventListener('submit', event => {
  event.preventDefault();
  const name = title.value.trim();
  if (!name) {
    title.setAttribute('aria-invalid', 'true');
    status.textContent = '请输入待办名称。';
    title.focus();
    return;
  }
  const task = document.createElement('li');
  task.textContent = name;
  tasks.append(task);
  empty.hidden = true;
  title.removeAttribute('aria-invalid');
  form.reset();
  status.textContent = '已添加待办。';
  title.focus();
});
