/** Contract returned by the API health endpoint. */
export interface HealthResponse {
  status: "ok";
  service: "gosmart-api";
}
