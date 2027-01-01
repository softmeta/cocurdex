export function selectAcpAuthMethod(
  priority: string[],
  advertised: { id: string }[] | undefined,
): string | null {
  return (
    priority.find((id) => advertised?.some((method) => method.id === id)) ??
    null
  );
}
