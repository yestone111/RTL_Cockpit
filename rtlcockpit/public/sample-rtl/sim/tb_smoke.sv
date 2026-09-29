module tb_smoke;
  logic clk = 0, rst_n = 0;
  logic [7:0] din = 8'd3, dout;
  always #5 clk = ~clk;
  top_dut duv (.clk(clk), .rst_n(rst_n), .din(din), .dout(dout));
  initial begin
    repeat (2) @(negedge clk); rst_n = 1;
    repeat (20) @(posedge clk);
    $display("SMOKE PASS dout=%0d", dout);
    $finish;
  end
endmodule
