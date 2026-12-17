import "@fontsource-variable/inter";
import "./styles/global.css";
import "./features/publication/site.css";
import {hydrateRoot} from "react-dom/client";
import {PublicSite,type PublicPage} from "./features/publication/PublicSite";
const root=document.getElementById("public-root")!;
hydrateRoot(root,<PublicSite page={root.dataset.page as PublicPage}/>);
