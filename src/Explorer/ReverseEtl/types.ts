// The Cosmos DB container a Reverse ETL copy job writes to.
export interface ContainerTarget {
  accountId: string; // ARM resource ID of the account
  documentEndpoint: string;
  databaseId: string;
  containerId: string;
}
