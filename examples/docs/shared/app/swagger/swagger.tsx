"use client";

import { useEffect, useRef } from "react";
import { SwaggerUIBundle } from "swagger-ui-dist";
import "swagger-ui-dist/swagger-ui.css";

export function Swagger() {
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    SwaggerUIBundle({ domNode: container.current, url: "/openapi.json" });
  }, []);

  return <div ref={container} />;
}
