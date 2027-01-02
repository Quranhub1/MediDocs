const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const path = require('path');
const rateLimit = require('express-rate-limit');
const app = express();
const d1Client = require('./server/d1-client');
const registerTursoResourceReadRoutes = require('./server/routes/d1-resource-reads');
const { registerResourceCatalogueSyncRoutes } = require('./server/routes/resource-catalogue-sync');
const { sanitizeResourceDocument } = require('./server/resource-sanitizer');

app.set('trust proxy', 1);
