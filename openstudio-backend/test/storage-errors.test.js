'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.STORAGE_BUCKET = process.env.STORAGE_BUCKET || 'b';
const storage = require('../src/storage');

test('stockage : un refus sans détail (403) donne un message lisible', async () => {
  const err = Object.assign(new Error('UnknownError'), { name: 'UnknownError', $metadata: { httpStatusCode: 403 } });
  const orig = require('@aws-sdk/client-s3').S3Client.prototype.send;
  require('@aws-sdk/client-s3').S3Client.prototype.send = async () => { throw err; };
  try {
    await assert.rejects(storage.head('uploads/x.mp4'), /plafond journalier de téléchargement/);
  } finally {
    require('@aws-sdk/client-s3').S3Client.prototype.send = orig;
  }
});
