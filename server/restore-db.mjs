import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '.env') });

const mongoose = (await import('mongoose')).default;
const { MongoClient, BSON } = mongoose.mongo;
const { EJSON } = BSON;

const targetUri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/sfa_cms?replicaSet=rs0';
const dumpPath = path.join(__dirname, 'sfa_cms_dump.ejson');
const raw = await fs.readFile(dumpPath, 'utf8');
const dump = EJSON.parse(raw);

const client = new MongoClient(targetUri, { serverSelectionTimeoutMS: 15000 });
await client.connect();
const db = client.db();

for (const [name, docs] of Object.entries(dump)) {
  const col = db.collection(name);
  await col.deleteMany({});
  if (Array.isArray(docs) && docs.length > 0) {
    await col.insertMany(docs, { ordered: false });
  }
  console.log(`Restored ${name}: ${docs.length} doc(s)`);
}

await client.close();
console.log('DONE restoring sfa_cms!');
