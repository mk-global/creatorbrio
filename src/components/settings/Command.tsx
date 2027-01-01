export function Command({ children }: { children: string }) {
  return <code className="mt-2 block overflow-x-auto rounded-lg bg-ink px-4 py-3 font-mono text-[13.5px] whitespace-nowrap text-white">{children}</code>;
}
