import React, { useMemo, useState } from "react";
import { useJobHistory } from "../api/jobs";
import { Card, CardContent } from "../../../components/ui/card";
import { Button } from "../../../components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../../components/ui/table";
import { FileQuestion, ChevronLeft, ChevronRight, Search } from "lucide-react";

interface HistoryViewProps {
  shopId: string | undefined;
}

const statusOptions = ["", "PENDING", "PRINTING", "PRINTED", "DELETED", "FAILED"];

export const HistoryView: React.FC<HistoryViewProps> = ({ shopId }) => {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [searchInput, setSearchInput] = useState("");

  const filters = useMemo(
    () => ({
      page,
      limit: 10,
      status: status || undefined,
      search: search || undefined,
    }),
    [page, status, search]
  );

  const { data, isLoading, isError, refetch } = useJobHistory(shopId, filters);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setSearch(searchInput.trim());
  };

  if (!shopId) {
    return (
      <Card className="border shadow-sm">
        <CardContent className="p-10 text-center text-sm text-slate-400">
          Load a shop to view job history.
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <Card className="border shadow-sm">
        <CardContent className="p-4 flex flex-col sm:flex-row gap-3">
          <form onSubmit={handleSearchSubmit} className="flex flex-1 gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
              <input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search filename..."
                className="w-full h-9 pl-8 pr-2 border rounded-lg text-xs font-semibold bg-transparent outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
            <Button type="submit" size="sm" className="h-9 text-xs font-bold">
              Search
            </Button>
          </form>
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
            className="h-9 px-2 border rounded-lg text-xs font-bold bg-transparent outline-none"
          >
            {statusOptions.map((s) => (
              <option key={s} value={s}>
                {s || "All statuses"}
              </option>
            ))}
          </select>
        </CardContent>
      </Card>

      <Card className="border shadow-sm overflow-hidden">
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-10 text-center text-sm text-slate-400 animate-pulse">
              Loading history...
            </div>
          ) : isError ? (
            <div className="p-10 text-center space-y-3">
              <p className="text-sm font-bold text-slate-600">Failed to load history</p>
              <Button size="sm" variant="outline" onClick={() => refetch()}>
                Retry
              </Button>
            </div>
          ) : !data || data.jobs.length === 0 ? (
            <div className="flex flex-col items-center justify-center p-12 text-slate-400">
              <FileQuestion className="h-10 w-10 mb-3" />
              <p className="text-sm font-bold">No history found</p>
            </div>
          ) : (
            <Table>
              <TableHeader className="bg-slate-50/50 dark:bg-slate-950/20">
                <TableRow>
                  <TableHead className="font-bold text-xs uppercase">File</TableHead>
                  <TableHead className="font-bold text-xs uppercase">Status</TableHead>
                  <TableHead className="font-bold text-xs uppercase">Pages</TableHead>
                  <TableHead className="font-bold text-xs uppercase">Created</TableHead>
                  <TableHead className="font-bold text-xs uppercase">Submitted</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.jobs.map((job) => (
                  <TableRow key={job.id}>
                    <TableCell>
                      <p className="text-xs font-bold truncate max-w-[220px]" title={job.file_name}>
                        {job.file_name}
                      </p>
                      <p className="text-[10px] text-slate-400">
                        #{job.session_id.substring(0, 8).toUpperCase()}
                      </p>
                    </TableCell>
                    <TableCell>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded border">
                        {job.status}
                      </span>
                    </TableCell>
                    <TableCell className="text-xs font-mono">
                      {job.page_count ?? "—"}
                    </TableCell>
                    <TableCell className="text-xs text-slate-500">
                      {new Date(job.created_at).toLocaleString()}
                    </TableCell>
                    <TableCell className="text-xs text-slate-500">
                      {job.printed_at
                        ? new Date(job.printed_at).toLocaleString()
                        : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {data && data.pagination.totalPages > 1 && (
        <div className="flex items-center justify-between text-xs font-bold text-slate-500">
          <span>
            Page {data.pagination.page} of {data.pagination.totalPages} ({data.pagination.total}{" "}
            jobs)
          </span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="h-8"
            >
              <ChevronLeft className="h-3.5 w-3.5" /> Prev
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={page >= data.pagination.totalPages}
              onClick={() => setPage((p) => p + 1)}
              className="h-8"
            >
              Next <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};
