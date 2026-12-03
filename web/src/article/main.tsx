import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import Article from "./Article";
import "../styles.css";
import "./article.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Article />
  </StrictMode>,
);
