'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { sendLead } = require('../public/lead.js');

const fields = { name: ' Asha ', email: 'a@example.com', vehicle: 'bike', city: ' ', message: '', consent: 'on', website: '' };

test('a lead is posted in the contract shape and server errors are shown', async () => {
  let sent;
  global.fetch = async (url, opts) => {
    sent = [url, opts.method, JSON.parse(opts.body)];
    return new Response('{"ok":true}', { status: 201 });
  };
  await sendLead(fields);
  assert.deepStrictEqual(sent, ['/api/v1/leads', 'POST', { name: 'Asha', email: 'a@example.com', vehicle: 'bike', consent: true, website: '' }]);

  global.fetch = async () => new Response('{"detail":"Too many requests"}', { status: 429 });
  await assert.rejects(sendLead(fields), /Too many requests/);
});
