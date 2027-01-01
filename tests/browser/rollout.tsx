import { render } from "@solidjs/web";
import { AuthProvider } from "@/lib/auth";

render(
  () => (
    <AuthProvider>
      <p>Ledger mounted</p>
    </AuthProvider>
  ),
  document.getElementById("root")!,
);
