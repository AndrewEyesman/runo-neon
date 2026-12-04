#!/usr/bin/env node
import { execSync } from 'node:child_process';

const API_BASE = 'https://api.render.com/v1';
const SERVICE_NAME = 'runo-neon';
const DEFAULT_REPO = 'https://github.com/AndrewEyesman/runo-neon';

function getRepoUrl() {
  if (process.env.RUNO_REPO_URL) return process.env.RUNO_REPO_URL;
  try {
    const raw = execSync('git remote get-url origin', { encoding: 'utf8' }).trim();
    if (raw.startsWith('git@github.com:')) {
      return 'https://github.com/' + raw.slice('git@github.com:'.length).replace(/\.git$/, '');
    }
    if (raw.startsWith('https://')) {
      return raw.replace(/\.git$/, '');
    }
  } catch {
    // Fall back to default repo URL
  }
  return DEFAULT_REPO;
}

async function renderApi(path, { method = 'GET', body = null } = {}) {
  const apiKey = process.env.RENDER_API_KEY;
  if (!apiKey) {
    throw new Error('RENDER_API_KEY environment variable is required.');
  }
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    Accept: 'application/json',
  };
  if (body !== null) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`Render API ${method} ${path} failed (${res.status}): ${JSON.stringify(json)}`);
  }
  return json;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function findExistingService() {
  const list = await renderApi(`/services?name=${encodeURIComponent(SERVICE_NAME)}&limit=20`);
  if (!Array.isArray(list)) return null;
  for (const item of list) {
    const svc = item.service || item;
    if (svc && svc.name === SERVICE_NAME && svc.type === 'web_service') {
      return svc;
    }
  }
  return null;
}

async function getOwnerId() {
  const owners = await renderApi('/owners');
  if (!Array.isArray(owners) || owners.length === 0) {
    throw new Error('No Render workspace owners found.');
  }
  const first = owners[0].owner || owners[0];
  if (!first?.id) {
    throw new Error('Could not determine Render owner ID.');
  }
  return first.id;
}

async function createService(ownerId, repoUrl) {
  const payload = {
    type: 'web_service',
    name: SERVICE_NAME,
    ownerId,
    repo: repoUrl,
    branch: 'main',
    autoDeploy: 'yes',
    serviceDetails: {
      runtime: 'node',
      plan: 'free',
      healthCheckPath: '/api/health',
      envSpecificDetails: {
        buildCommand: 'npm install',
        startCommand: 'npm start',
      },
    },
  };
  const created = await renderApi('/services', { method: 'POST', body: payload });
  return {
    service: created.service || created,
    deployId: created.deployId || null,
  };
}

async function waitForDeployLive(serviceId, deployId, timeoutMs = 10 * 60 * 1000) {
  const start = Date.now();
  let lastStatus = '';
  while (Date.now() - start < timeoutMs) {
    const deploy = await renderApi(`/services/${encodeURIComponent(serviceId)}/deploys/${encodeURIComponent(deployId)}`);
    const status = deploy.status;
    if (status !== lastStatus) {
      console.log(`Deploy ${deployId} status: ${status}`);
      lastStatus = status;
    }
    if (status === 'live') {
      return deploy;
    }
    if (['build_failed', 'update_failed', 'canceled', 'deactivated', 'pre_deploy_failed'].includes(status)) {
      throw new Error(`Deploy ${deployId} ended with status: ${status}`);
    }
    await sleep(5000);
  }
  throw new Error(`Timed out waiting for deploy ${deployId} to go live.`);
}

async function waitForHealth(publicUrl, attempts = 12) {
  const healthUrl = `${publicUrl.replace(/\/$/, '')}/api/health`;
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(healthUrl);
      if (res.status === 200) {
        const body = await res.json();
        console.log(`Health check OK (${res.status}): ${JSON.stringify(body)}`);
        return;
      }
      console.log(`Health check attempt ${i}/${attempts} returned ${res.status}`);
    } catch (err) {
      console.log(`Health check attempt ${i}/${attempts} failed: ${err.message}`);
    }
    await sleep(4000);
  }
  throw new Error(`Health check failed at ${healthUrl}`);
}

async function main() {
  const repoUrl = getRepoUrl();
  let service = await findExistingService();
  let deployId = null;

  if (service) {
    console.log(`Found existing Render service ${service.name} (${service.id}).`);
    if (service.serviceDetails?.plan && service.serviceDetails.plan !== 'free') {
      throw new Error(`Refusing to deploy: service ${service.id} is not on the free plan.`);
    }
    const triggered = await renderApi(`/services/${encodeURIComponent(service.id)}/deploys`, {
      method: 'POST',
      body: { clearCache: 'do_not_clear' },
    });
    deployId = triggered.id || triggered.deploy?.id;
  } else {
    console.log(`Creating Render free-tier web service ${SERVICE_NAME} from ${repoUrl}...`);
    const ownerId = await getOwnerId();
    const created = await createService(ownerId, repoUrl);
    service = created.service;
    deployId = created.deployId;
    console.log(`Created service ${service.name} (${service.id}).`);

    if (!deployId) {
      const deploys = await renderApi(`/services/${encodeURIComponent(service.id)}/deploys?limit=5`);
      if (Array.isArray(deploys) && deploys.length > 0) {
        deployId = (deploys[0].deploy || deploys[0]).id;
      } else {
        const triggered = await renderApi(`/services/${encodeURIComponent(service.id)}/deploys`, {
          method: 'POST',
          body: { clearCache: 'do_not_clear' },
        });
        deployId = triggered.id || triggered.deploy?.id;
      }
    }
  }

  if (!deployId) {
    throw new Error('Could not determine deploy ID.');
  }

  await waitForDeployLive(service.id, deployId);

  // Refresh service details to obtain the public URL
  const refreshed = await renderApi(`/services/${encodeURIComponent(service.id)}`);
  const svc = refreshed.service || refreshed;
  const publicUrl = svc.serviceDetails?.url || service.serviceDetails?.url;
  if (!publicUrl) {
    throw new Error('Could not determine public URL for Render service.');
  }

  await waitForHealth(publicUrl);

  console.log('');
  console.log(`Service ID: ${service.id}`);
  console.log(`Public URL: ${publicUrl}`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
