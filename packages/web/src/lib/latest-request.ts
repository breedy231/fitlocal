// Ignore responses that arrive after a newer request for the same thing was
// made. Call `begin()` when a request starts; the function it returns says
// whether that request is still the latest one.
export function createLatestGuard(): { begin: () => () => boolean } {
  let latest = 0;
  return {
    begin() {
      const mine = ++latest;
      return () => mine === latest;
    },
  };
}
