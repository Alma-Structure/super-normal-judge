import { questions } from './questions.js';

export function buildState(input) {
  return `車両：\n${input.vehicle}\n\n主な用途：\n${input.usage}\n\n装着を検討しているパーツ：\n${input.part}\n\n製品について：\n${input.partDescription}\n\n装着意図：\n${input.intent}`;
}

export function fetchJev(input, env, signal) {
  if (env.TYPESAFE_REQUESTS_PAUSED === 'true') throw new Error('Judgment requests paused');
  return fetch('https://api.typesafe.ai/v1/systemone', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.TYPESAFE_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ state: buildState(input), model: 'jev-1.13.0', questions }),
    redirect: 'manual',
    signal
  });
}
