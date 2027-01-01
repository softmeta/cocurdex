export function buildPolicyDefine(env = process.env) {
  const policy = env.WINDILO_BUILD_POLICY;
  return policy ? { __WINDILO_BUILD_POLICY__: policy } : {};
}
