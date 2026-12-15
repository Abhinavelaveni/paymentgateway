import { redirect } from "next/navigation";

// Opening the app lands on the store sign-in. Administrators can switch from there.
export default function Home() {
  redirect("/merchant");
}
