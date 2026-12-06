'use strict';
const s = require('../lib/service');
module.exports = s.handler(async () => s.config(), { methods: ['GET'] });
