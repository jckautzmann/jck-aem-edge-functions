/*
Copyright 2025 Adobe. All rights reserved.
This file is licensed to you under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License. You may obtain a copy
of the License at http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under
the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
OF ANY KIND, either express or implied. See the License for the specific language
governing permissions and limitations under the License.
*/

/// <reference types="@fastly/js-compute" />

import { CacheOverride } from "fastly:cache-override";
import * as response from './lib/response.js';
import { log } from './lib/log.js';
import { SecretStoreManager, getSettings } from './lib/config.js';
import { handleRequest as handleCugRequest } from './handler.js';

addEventListener("fetch", (event) => event.respondWith(handleRequest(event)));

async function handleRequest(event) {
  const req = event.request;

  let finalResponse;

  try {
    finalResponse = await handleCugRequest(req, {
      settings: getSettings(),
      getSecret: (name) => SecretStoreManager.getSecret(name),
      // CUG decisions need fresh origin headers, and Edge Delivery does not purge this inner cache
      originFetchOptions: { cacheOverride: new CacheOverride("pass") },
    });
  } catch (err) {
    console.log(err?.stack || err);
    finalResponse = response.error();
  }

  // Log the request and response
  log(req, finalResponse);

  return finalResponse;
}

