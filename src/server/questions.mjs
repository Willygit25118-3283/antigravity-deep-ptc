// Question cards: ported from DSH Deep PTC (dsh-deep-ptc-mode 2.9.1, MIT).
// The model posts a question card and ends its turn; the user answers on the card and the answer
// reaches the model as an ordinary user message (see messages.mjs).

import { objects, text } from './blocks.mjs';

export const QUESTION_KIND = 'question';
export const QUESTION_TYPES = ['single', 'multi', 'text'];
export const MAX_ANSWER = 1000;
const MAX_TITLE = 120;
const MAX_SUBTITLE = 200;
const MAX_PROMPT = 300;
const MAX_OPTIONS = 8;
const QUESTION_ID = /^[A-Za-z][A-Za-z0-9_]{0,23}$/u;
const QUESTION_GROUPS = ['goal', 'detail', 'requirement'];
const OPTION_VALUE = /^[A-Za-z0-9_.:@/+=-]{1,60}$/u;

function readOptions(value, path, issues) {
  if (!Array.isArray(value) || value.length < 2 || value.length > MAX_OPTIONS) {
    issues.push(`${path}.options: use 2-${MAX_OPTIONS} options`);
    return [];
  }
  const options = [];
  value.forEach((entry, index) => {
    const at = `${path}.options.${index}`;
    const label = text(objects(entry) ? entry.label : entry, 80);
    const raw = objects(entry) ? entry.value : undefined;
    const optionValue = raw === undefined ? `o${index + 1}` : text(raw, 60);
    if (label === '') { issues.push(`${at}: label required`); return; }
    if (!OPTION_VALUE.test(optionValue)) { issues.push(`${at}.value: use letters, digits or _ . : @ / + = -`); return; }
    const hint = text(objects(entry) ? entry.hint : undefined, 120);
    const effect = objects(entry) ? entry.effect : undefined;
    if (effect !== undefined && effect !== 'pause') issues.push(`${at}.effect: use "pause" or leave it out`);
    options.push({ value: optionValue, label, ...hint ? { hint } : {}, ...effect === 'pause' ? { effect } : {} });
  });
  if (new Set(options.map(option => option.value)).size !== options.length) issues.push(`${path}.options: values must be unique`);
  return options;
}

function readQuestion(value, index, issues) {
  const path = `questions.${index}`;
  if (!objects(value)) { issues.push(`${path}: expected an object`); return undefined; }
  const id = value.id === undefined ? `q${index + 1}` : text(value.id, 24);
  if (!QUESTION_ID.test(id)) issues.push(`${path}.id: use a letter then letters, digits or _`);
  const prompt = text(value.prompt, MAX_PROMPT);
  if (prompt === '') issues.push(`${path}.prompt: required`);
  const type = value.type === undefined ? (value.options === undefined ? 'text' : 'single') : value.type;
  if (!QUESTION_TYPES.includes(type)) { issues.push(`${path}.type: use single, multi or text`); return undefined; }
  const question = { id, prompt, type };
  if (type === 'text') {
    if (value.options !== undefined) issues.push(`${path}.options: a text question has no options`);
    const placeholder = text(value.placeholder, 80);
    if (placeholder) question.placeholder = placeholder;
  } else {
    question.options = readOptions(value.options, path, issues);
    const wanted = value.recommended === undefined ? [] : Array.isArray(value.recommended) ? value.recommended : [value.recommended];
    const picked = wanted.map(item => text(item, 60)).filter(item => question.options.some(option => option.value === item));
    if (wanted.length !== picked.length) issues.push(`${path}.recommended: use option values`);
    else if (type === 'single' && picked.length > 1) issues.push(`${path}.recommended: a single choice has one recommendation`);
    else if (picked.length > 0) question.recommended = type === 'single' ? picked[0] : picked;
  }
  if (value.optional === true) question.optional = true;
  if (value.group !== undefined) {
    if (typeof value.group === 'string' && QUESTION_GROUPS.includes(value.group)) question.group = value.group;
    else issues.push(`${path}.group: use goal, detail or requirement`);
  }
  return question;
}

// Normalise a question card body, or list what the model must fix. Reading it twice changes nothing.
export function readQuestionInput(value) {
  if (!objects(value)) return { issues: ['expected an object'] };
  const issues = [];
  const card = { kind: QUESTION_KIND, title: text(value.title, MAX_TITLE) };
  if (card.title === '') issues.push('title: required (the decision being asked)');
  const subtitle = text(value.subtitle, MAX_SUBTITLE);
  if (subtitle) card.subtitle = subtitle;
  if (!Array.isArray(value.questions) || value.questions.length < 1) {
    issues.push('questions: ask at least 1 question');
  } else {
    card.questions = value.questions.map((entry, index) => readQuestion(entry, index, issues)).filter(Boolean);
    if (new Set(card.questions.map(question => question.id)).size !== card.questions.length) issues.push('questions: ids must be unique');
  }
  return issues.length > 0 ? { issues } : { card };
}

// Check the user's answers against the card. A choice is one of the card's options or its own written answer.
export function readAnswers(card, raw) {
  const given = objects(raw) ? raw : {};
  const answers = {};
  for (const question of card.questions ?? []) {
    const value = given[question.id];
    if (question.type !== 'text' && objects(value) && typeof value.custom === 'string' && value.custom.trim()) {
      const custom = value.custom.trim().slice(0, MAX_ANSWER);
      if (question.type === 'multi' && Array.isArray(value.values) && value.values.length > 0) {
        const picked = value.values.filter(item => typeof item === 'string');
        if (picked.some(item => !question.options.some(option => option.value === item))) return { error: `${question.prompt}: not one of the options` };
        answers[question.id] = { values: [...new Set(picked)], custom };
      } else {
        answers[question.id] = { custom };
      }
      continue;
    }
    if (question.type === 'text') {
      const answer = typeof value === 'string' ? value.trim().slice(0, MAX_ANSWER) : '';
      if (answer !== '') answers[question.id] = answer;
    } else {
      const picked = (Array.isArray(value) ? value : value === undefined || value === '' ? [] : [value]).filter(item => typeof item === 'string');
      if (picked.some(item => !question.options.some(option => option.value === item))) return { error: `${question.prompt}: not one of the options` };
      if (question.type === 'single' && picked.length > 1) return { error: `${question.prompt}: choose one` };
      if (picked.length > 0) answers[question.id] = question.type === 'single' ? picked[0] : [...new Set(picked)];
    }
    if (answers[question.id] === undefined && question.optional !== true) return { error: `${question.prompt}: needs an answer` };
  }
  return { answers };
}

// Stored answers re-read for the snapshot: only known questions, only string values.
export function storedAnswers(card, value) {
  if (!objects(value)) return undefined;
  const answers = {};
  for (const question of card.questions ?? []) {
    const answer = value[question.id];
    if (objects(answer) && typeof answer.custom === 'string') {
      const vals = Array.isArray(answer.values) ? answer.values.filter(item => typeof item === 'string') : [];
      answers[question.id] = vals.length > 0 ? { values: vals, custom: answer.custom.slice(0, MAX_ANSWER) } : { custom: answer.custom.slice(0, MAX_ANSWER) };
    }
    else if (typeof answer === 'string') answers[question.id] = answer.slice(0, MAX_ANSWER);
    else if (Array.isArray(answer)) answers[question.id] = answer.filter(item => typeof item === 'string');
  }
  return answers;
}

// The options marked effect pause the user chose; a written answer is never an effect.
export function pauseChoices(card, answers) {
  const out = [];
  for (const question of card.questions ?? []) {
    const answer = answers?.[question.id];
    if (question.type === 'text' || answer === undefined) continue;
    const selected = objects(answer)
      ? (question.type === 'multi' && Array.isArray(answer.values) ? answer.values : [])
      : (Array.isArray(answer) ? answer : [answer]);
    for (const value of selected) {
      const option = question.options?.find(row => row.value === value);
      if (option?.effect === 'pause') out.push({ question: question.id, value, label: option.label });
    }
  }
  return out;
}
