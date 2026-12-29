const Campaign = require('../shared/campaign');
const pair = require('./campaign-rule-compatibility.json');

const current = Campaign.canonical(pair.current);
const supported = [pair.previous, ...pair.supported].map(rules => [Campaign.canonical(rules), rules]);

// Match exactly the reviewed signatures. Future rule edits require a new review.
function compatibleRules(rules, pinned) {
  if (!pinned || Campaign.canonical(rules) !== current) return rules;
  const identity = Campaign.canonical(pinned);
  return supported.find(([key]) => key === identity)?.[1] || rules;
}

module.exports = { compatibleRules };
