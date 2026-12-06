'use strict';
const s = require('../lib/service');
module.exports = s.handler(s.state, { methods: ['GET'] });
