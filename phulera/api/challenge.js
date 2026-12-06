'use strict';
const s = require('../lib/service');
module.exports = s.handler(s.challenge, { methods: ['POST'] });
