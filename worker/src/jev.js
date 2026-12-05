import { questions } from './questions.js';

export function buildState(input) {
  const { vehicle, usage, part, partDescription, intent } = input;
  return { vehicle, usage, part, partDescription, intent };
}

export function fetchJev(input, env, signal) {
  if (env.TYPESAFE_REQUESTS_PAUSED === 'true') throw new Error('Judgment requests paused');
  return fetch('https://api.typesafe.ai/v1/systemone', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.TYPESAFE_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ state: buildState(input), model: 'jev-1.14.0', questions }),
    redirect: 'manual',
    signal
  });
}
